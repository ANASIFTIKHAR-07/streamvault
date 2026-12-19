/**
 * INTEGRATION tests: the real service against the real Postgres (svi_test database).
 * These prove the two protection layers work, including under concurrency.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { testUser } from "../setup/owner.js";
import { closeClients, pgPool } from "../../src/clients.js";
import {
  createVideo,
  deleteVideo,
  getVideo,
  transitionStatus,
} from "../../src/modules/videos/service.js";
import type { VideoStatus } from "../../src/db/schema.js";

const EIGHT_GB = 8 * 1024 ** 3; // 8,589,934,592 bytes: bigger than a Postgres INTEGER can hold

async function newVideo(sizeBytes = 1_000_000) {
  return createVideo({
    ownerId: await testUser(),
    title: "Closures explained",
    originalFilename: "lecture.mp4",
    contentType: "video/mp4",
    sizeBytes,
  });
}

/** Create a video and walk it through legal transitions to reach `target`. */
async function videoIn(target: VideoStatus) {
  const path: Record<VideoStatus, VideoStatus[]> = {
    uploading: [],
    uploaded: ["uploaded"],
    processing: ["uploaded", "processing"],
    ready: ["uploaded", "processing", "ready"],
    failed: ["uploaded", "processing", "failed"],
    expired: ["expired"],
  };
  const video = await newVideo();
  let current: VideoStatus = "uploading";
  for (const next of path[target]) {
    const result = await transitionStatus(video.id, current, next, { failureReason: "test" });
    if (!result.ok) throw new Error(`setup failed: ${current} → ${next}: ${result.reason}`);
    current = next;
  }
  return video.id;
}

beforeEach(async () => {
  await pgPool.query("TRUNCATE videos CASCADE");
});

afterAll(async () => {
  await closeClients();
});

describe("createVideo", () => {
  it("starts every new video in 'uploading' with a UUID", async () => {
    const video = await newVideo();
    expect(video.status).toBe("uploading");
    expect(video.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(video.failureReason).toBeNull();
    expect(video.deletedAt).toBeNull();
  });

  it("stores an 8 GB size exactly (BIGINT, not INTEGER)", async () => {
    const video = await newVideo(EIGHT_GB);
    const reloaded = await getVideo(video.id);
    expect(reloaded?.sizeBytes).toBe(EIGHT_GB);
  });
});

describe("transitionStatus: legal moves", () => {
  it("follows the happy path uploading → uploaded → processing → ready", async () => {
    const id = await videoIn("ready");
    expect((await getVideo(id))?.status).toBe("ready");
  });

  it("updates status_changed_at on every move", async () => {
    const video = await newVideo();
    await new Promise((r) => setTimeout(r, 20));
    const result = await transitionStatus(video.id, "uploading", "uploaded");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.video.statusChangedAt.getTime()).toBeGreaterThan(video.statusChangedAt.getTime());
    }
  });

  it("stores a failure reason, and a retry clears it", async () => {
    const id = await videoIn("processing");
    const failed = await transitionStatus(id, "processing", "failed", { failureReason: "corrupt file" });
    expect(failed.ok && failed.video.failureReason).toBe("corrupt file");

    const retried = await transitionStatus(id, "failed", "uploaded");
    expect(retried.ok && retried.video.failureReason).toBeNull();
  });
});

describe("transitionStatus: an unfinished upload", () => {
  it("expires with a reason and can never be retried (there is no file)", async () => {
    const video = await newVideo();
    const expired = await transitionStatus(video.id, "uploading", "expired", {
      failureReason: "upload_abandoned",
    });
    expect(expired.ok && expired.video.failureReason).toBe("upload_abandoned");
    expect((await transitionStatus(video.id, "expired", "uploaded")).ok).toBe(false);
  });
});

describe("transitionStatus: layer 1, illegal moves are rejected in code", () => {
  it("rejects uploading → ready and leaves the database untouched", async () => {
    const video = await newVideo();
    const result = await transitionStatus(video.id, "uploading", "ready");
    expect(result).toEqual({ ok: false, reason: "illegal_transition", from: "uploading", to: "ready" });
    expect((await getVideo(video.id))?.status).toBe("uploading");
  });

  it("never moves a ready video", async () => {
    const id = await videoIn("ready");
    const result = await transitionStatus(id, "ready", "processing");
    expect(result.ok).toBe(false);
    expect((await getVideo(id))?.status).toBe("ready");
  });
});

describe("transitionStatus: layer 2, the database guards the current status", () => {
  it("reports a conflict when the video is no longer in `from`", async () => {
    const id = await videoIn("processing");
    // Caller believes it's still "uploaded" (stale information)
    const result = await transitionStatus(id, "uploaded", "processing");
    expect(result).toEqual({ ok: false, reason: "conflict", currentStatus: "processing" });
  });

  it("reports not_found for unknown, malformed and soft-deleted videos", async () => {
    expect(await transitionStatus(randomUUID(), "uploading", "uploaded")).toEqual({ ok: false, reason: "not_found" });
    expect(await transitionStatus("not-a-uuid", "uploading", "uploaded")).toEqual({ ok: false, reason: "not_found" });

    const video = await newVideo();
    expect(await deleteVideo(video.id)).toBe(true);
    expect(await transitionStatus(video.id, "uploading", "uploaded")).toEqual({ ok: false, reason: "not_found" });
    expect(await getVideo(video.id)).toBeUndefined();
  });

  it("the database itself rejects a status that doesn't exist", async () => {
    await expect(
      pgPool.query(
        `INSERT INTO videos (title, original_filename, content_type, size_bytes, status)
         VALUES ('x', 'x.mp4', 'video/mp4', 1, 'procesing')`,
      ),
    ).rejects.toThrow(/invalid input value for enum video_status/);
  });
});

describe("transitionStatus: CONCURRENCY (the Week 1 gate)", () => {
  it("two workers claiming the same video at the same moment → exactly one wins", async () => {
    const id = await videoIn("uploaded");

    const [a, b] = await Promise.all([
      transitionStatus(id, "uploaded", "processing"),
      transitionStatus(id, "uploaded", "processing"),
    ]);

    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, reason: "conflict", currentStatus: "processing" }]);
  });

  it("10 workers × 20 videos: every video is claimed exactly once", async () => {
    const ids = await Promise.all(Array.from({ length: 20 }, () => videoIn("uploaded")));

    for (const id of ids) {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => transitionStatus(id, "uploaded", "processing")),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.reason === "conflict")).toHaveLength(9);
    }
  });
});
