/**
 * INTEGRATION tests: real HTTP routes, real Postgres, real storage (RustFS).
 * Each block matches a Module 2 gate or a failure we designed for.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  CompleteMultipartUploadCommand,
  GetObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { closeClients, pgPool, s3 } from "@streamvault/shared";
import { config } from "../../src/config.js";
import { cleanupUploads } from "../../src/modules/uploads/service.js";
import { signedIn, type Client } from "../setup/client.js";
import * as storage from "../../src/modules/uploads/storage.js";
import { deleteVideo, getVideo, originalKey } from "@streamvault/shared";

const MB = 1024 ** 2;
const PART = 5 * MB; // set in vitest.config.ts
const FILE = randomBytes(11 * MB); // 3 parts: 5 + 5 + 1 MB
const Bucket = config.s3.bucket;

let app: Awaited<ReturnType<typeof buildApp>>;
let me: Client;

beforeAll(async () => {
  app = await buildApp();
  me = await signedIn(app);
});
beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
});
afterAll(async () => {
  await app.close();
  await closeClients();
});

// ── Helpers: what a browser would do ────────────────────────────────────────────

const post = (url: string, payload?: object) => me.inject({ method: "POST", url, payload });

const startRequest = (overrides: object = {}) =>
  post("/uploads", {
    title: "Closures explained",
    filename: "lecture.mp4",
    contentType: "video/mp4",
    sizeBytes: FILE.length,
    ...overrides,
  });

async function start(overrides: object = {}): Promise<string> {
  const res = await startRequest(overrides);
  expect(res.statusCode).toBe(201);
  return res.json().videoId;
}

async function sign(videoId: string, partNumbers: number[]) {
  const res = await post(`/uploads/${videoId}/part-urls`, { partNumbers });
  expect(res.statusCode).toBe(200);
  return res.json().parts as { partNumber: number; sizeBytes: number; url: string }[];
}

const bytesOf = (n: number) => FILE.subarray((n - 1) * PART, n * PART);
const put = (url: string, body: Uint8Array) =>
  fetch(url, { method: "PUT", body: new Uint8Array(body) });

async function sendParts(videoId: string, partNumbers: number[]) {
  for (const p of await sign(videoId, partNumbers)) {
    expect((await put(p.url, bytesOf(p.partNumber))).status).toBe(200);
  }
}

const progress = async (videoId: string) => (await me.inject(`/uploads/${videoId}`)).json();
const complete = (videoId: string) => post(`/uploads/${videoId}/complete`);

const makeExpired = (videoId: string) =>
  pgPool.query(
    "UPDATE upload_sessions SET expires_at = now() - interval '1 minute' WHERE video_id = $1",
    [videoId],
  );

async function sessionRow(videoId: string) {
  const { rows } = await pgPool.query("SELECT * FROM upload_sessions WHERE video_id = $1", [videoId]);
  return rows[0];
}

async function unfinishedInStorage(videoId: string): Promise<number> {
  const res = await s3.send(
    new ListMultipartUploadsCommand({ Bucket, Prefix: originalKey(videoId) }),
  );
  return res.Uploads?.length ?? 0;
}

/** Join directly in storage, like a server that crashed before updating Postgres. */
async function joinThenCrash(videoId: string) {
  const where = {
    Bucket,
    Key: originalKey(videoId),
    UploadId: (await sessionRow(videoId)).s3_upload_id as string,
  };
  const { Parts } = await s3.send(new ListPartsCommand(where));
  await s3.send(
    new CompleteMultipartUploadCommand({
      ...where,
      MultipartUpload: { Parts: Parts!.map(({ PartNumber, ETag }) => ({ PartNumber, ETag })) },
    }),
  );
}

// ── Tests ───────────────────────────────────────────────────────────────────────

describe("start", () => {
  it("returns the plan: how many parts and how big", async () => {
    const res = await startRequest();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ partSizeBytes: PART, totalParts: 3 });
  });

  it("rejects a file over the limit and saves nothing", async () => {
    const res = await startRequest({ sizeBytes: 50 * 1024 ** 3 });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: "file_too_large", maxBytes: config.uploads.maxBytes });
    expect((await pgPool.query("SELECT 1 FROM videos")).rowCount).toBe(0);
  });

  it.each([
    ["sizeBytes", { sizeBytes: 0 }],
    ["sizeBytes", { sizeBytes: 1.5 }],
    ["contentType", { contentType: "application/x-msdownload" }],
    ["title", { title: "   " }],
  ])("rejects an invalid %s (%j)", async (field, bad) => {
    const res = await startRequest(bad);
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].field).toBe(field);
  });

  it("if storage is down: an error now, and cleanup removes the leftover row later", async () => {
    const spy = vi.spyOn(s3, "send").mockRejectedValueOnce(new Error("storage down") as never);
    const res = await startRequest();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal_error" }); // no internal details
    spy.mockRestore();

    const { rows } = await pgPool.query("SELECT id FROM videos");
    await makeExpired(rows[0].id);
    expect(await cleanupUploads()).toEqual({ expired: 1, recovered: 0, failed: 0 });
    expect((await getVideo(rows[0].id))?.status).toBe("expired");
  });
});

describe("upload and resume", () => {
  it("resumes after a cut with only the missing parts; the result is identical", async () => {
    const id = await start();
    await sendParts(id, [1, 3]); // ...then the connection drops

    const after = await progress(id);
    expect(after).toMatchObject({ status: "uploading", uploadedParts: [1, 3], totalParts: 3 });

    await sendParts(id, [2]);
    expect((await complete(id)).json()).toEqual({ videoId: id, status: "uploaded" });

    const file = await s3.send(new GetObjectCommand({ Bucket, Key: originalKey(id) }));
    const bytes = await file.Body!.transformToByteArray();
    const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    expect(sha(bytes)).toBe(sha(FILE));
  });

  it("completing too early names the missing parts and keeps the upload alive", async () => {
    const id = await start();
    await sendParts(id, [1]);
    const res = await complete(id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "parts_missing", missingParts: [2, 3] });
    expect((await progress(id)).uploadedParts).toEqual([1]);
  });

  it("answers 404 for unknown and malformed ids", async () => {
    for (const id of [randomUUID(), "not-a-uuid"]) {
      expect((await me.inject(`/uploads/${id}`)).statusCode).toBe(404);
      expect((await complete(id)).statusCode).toBe(404);
      expect((await post(`/uploads/${id}/part-urls`, { partNumbers: [1] })).statusCode).toBe(404);
    }
  });
});

describe("GATE: file bytes never pass through the API", () => {
  it("signed URLs point at storage, and the API refuses large bodies", async () => {
    const id = await start();
    const [part] = await sign(id, [1]);
    expect(new URL(part!.url).origin).toBe(new URL(config.s3.publicEndpoint).origin);

    const res = await me.inject({
      method: "POST",
      url: `/uploads/${id}/complete`,
      headers: { "content-type": "application/json" },
      payload: Buffer.alloc(2 * MB, " "),
    });
    expect(res.statusCode).toBe(413);
  });
});

describe("someone else's upload", () => {
  it("looks like it doesn't exist: no progress, no URLs, no completing", async () => {
    const id = await start();
    const other = await signedIn(app, "other@test.local");
    expect((await other.inject(`/uploads/${id}`)).statusCode).toBe(404);
    expect((await other.post(`/uploads/${id}/part-urls`, { partNumbers: [1] })).statusCode).toBe(404);
    expect((await other.post(`/uploads/${id}/complete`)).statusCode).toBe(404);
  });
});

describe("the lying client", () => {
  it("storage refuses a part that is bigger or smaller than signed", async () => {
    const id = await start();
    const [part] = await sign(id, [3]); // the 1 MB part
    expect((await put(part!.url, Buffer.alloc(5 * MB))).status).toBe(403);
    expect((await put(part!.url, Buffer.alloc(10))).status).toBe(403);
    expect((await progress(id)).uploadedParts).toEqual([]);
  });

  it("gets no URL for parts the declared size doesn't need", async () => {
    const id = await start();
    const res = await post(`/uploads/${id}/part-urls`, { partNumbers: [3, 4] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_part_number", totalParts: 3 });
  });

  it("if storage did accept a wrong size, complete rejects it and deletes everything", async () => {
    const id = await start();
    await sendParts(id, [1, 2]);
    await s3.send(
      new UploadPartCommand({
        Bucket,
        Key: originalKey(id),
        UploadId: (await sessionRow(id)).s3_upload_id,
        PartNumber: 3,
        Body: Buffer.alloc(2 * MB), // should be 1 MB
      }),
    );
    const res = await complete(id);
    expect(res.statusCode).toBe(422);
    expect(await getVideo(id)).toMatchObject({ status: "expired", failureReason: "size_mismatch" });
    expect(await unfinishedInStorage(id)).toBe(0);
    expect(await storage.originalSize(id)).toBeUndefined();
  });
});

describe("GATE: duplicate complete requests create exactly one video", () => {
  it("5 at the same moment, then one more: all succeed, one video", async () => {
    const id = await start();
    await sendParts(id, [1, 2, 3]);

    const all = await Promise.all(Array.from({ length: 5 }, () => complete(id)));
    all.push(await complete(id));
    expect(all.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await pgPool.query("SELECT status FROM videos")).rows).toEqual([{ status: "uploaded" }]);
    // ...and exactly one request to process it, saved together with the new status.
    const events = await pgPool.query("SELECT topic, subject_id FROM outbox_events");
    expect(events.rows).toEqual([{ topic: "prepare", subject_id: id }]);
  });
});

describe("crash after the join, before Postgres was updated", () => {
  it("a retried complete finds the file and finishes", async () => {
    const id = await start();
    await sendParts(id, [1, 2, 3]);
    await joinThenCrash(id);
    expect((await getVideo(id))?.status).toBe("uploading");

    expect((await complete(id)).json()).toEqual({ videoId: id, status: "uploaded" });
  });

  it("without a retry, cleanup finishes the upload instead of deleting a good file", async () => {
    const id = await start();
    await sendParts(id, [1, 2, 3]);
    await joinThenCrash(id);
    await makeExpired(id);

    expect(await cleanupUploads()).toEqual({ expired: 0, recovered: 1, failed: 0 });
    expect((await getVideo(id))?.status).toBe("uploaded");
    expect(await storage.originalSize(id)).toBe(FILE.length);
  });
});

describe("GATE: abandoned uploads are cleaned up automatically", () => {
  it("expires the video, deletes the parts, and later requests get 410", async () => {
    const id = await start();
    await sendParts(id, [1]);
    expect(await unfinishedInStorage(id)).toBe(1);
    await makeExpired(id);

    expect(await cleanupUploads()).toEqual({ expired: 1, recovered: 0, failed: 0 });
    expect(await getVideo(id)).toMatchObject({
      status: "expired",
      failureReason: "upload_abandoned",
    });
    expect(await unfinishedInStorage(id)).toBe(0);

    const res = await complete(id);
    expect(res.statusCode).toBe(410);
    expect(res.json()).toEqual({ error: "upload_closed", status: "expired" });
    expect((await post(`/uploads/${id}/part-urls`, { partNumbers: [1] })).statusCode).toBe(410);
  });

  it("leaves active and completed uploads alone", async () => {
    const active = await start();
    const done = await start();
    await sendParts(done, [1, 2, 3]);
    await complete(done);
    await makeExpired(done);

    expect(await cleanupUploads()).toEqual({ expired: 0, recovered: 0, failed: 0 });
    expect((await getVideo(active))?.status).toBe("uploading");
    expect(await storage.originalSize(done)).toBe(FILE.length);
  });

  it("activity pushes the expiry forward (24 hours, sliding)", async () => {
    const id = await start();
    await makeExpired(id);
    await sign(id, [1]);
    expect(await cleanupUploads()).toEqual({ expired: 0, recovered: 0, failed: 0 });
    const hoursLeft = ((await sessionRow(id)).expires_at.getTime() - Date.now()) / 3_600_000;
    expect(hoursLeft).toBeGreaterThan(23.9);
  });

  it("if deleting fails, the next run tries again", async () => {
    const id = await start();
    await sendParts(id, [1]);
    await makeExpired(id);

    const realSend = s3.send.bind(s3) as (command: unknown) => Promise<unknown>;
    const spy = vi.spyOn(s3, "send").mockImplementation(((command: unknown) =>
      command instanceof ListMultipartUploadsCommand
        ? Promise.reject(new Error("storage down"))
        : realSend(command)) as never);
    expect(await cleanupUploads()).toEqual({ expired: 0, recovered: 0, failed: 1 });
    spy.mockRestore();
    expect((await getVideo(id))?.status).toBe("expired");
    expect(await unfinishedInStorage(id)).toBe(1); // still costing money

    expect(await cleanupUploads()).toEqual({ expired: 1, recovered: 0, failed: 0 });
    expect(await unfinishedInStorage(id)).toBe(0);
    expect(await cleanupUploads()).toEqual({ expired: 0, recovered: 0, failed: 0 });
  });

  it("removes the parts of a video that was deleted mid-upload", async () => {
    const id = await start();
    await sendParts(id, [1]);
    await deleteVideo(id);
    await makeExpired(id);
    expect(await cleanupUploads()).toEqual({ expired: 1, recovered: 0, failed: 0 });
    expect(await unfinishedInStorage(id)).toBe(0);
  });

  it("complete and cleanup racing never leaves a half state", async () => {
    for (let i = 0; i < 10; i++) {
      const id = await start({ sizeBytes: MB });
      const [part] = await sign(id, [1]);
      await put(part!.url, FILE.subarray(0, MB));
      await makeExpired(id);

      const [res] = await Promise.all([complete(id), cleanupUploads()]);
      const status = (await getVideo(id))?.status;
      const size = await storage.originalSize(id);
      // Either it won completely, or it's gone completely.
      if (status === "uploaded") {
        expect([res.statusCode, size]).toEqual([200, MB]);
      } else {
        expect([status, res.statusCode, size]).toEqual(["expired", 410, undefined]);
      }
    }
  });
});
