/** INTEGRATION tests: real FFmpeg, storage, Postgres and Redis, with tiny videos. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import {
  closeClients, createVideo, db, getVideo, originalKey, outbox, pgPool, processing, hlsOutputFolder, keys, s3, transitionStatus,
} from "@streamvault/shared";
import { Worker } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testUser } from "../../../packages/shared/test/setup/owner.js";
import { config } from "../src/config.js";
import { handlePrepare, handleTranscode, ShutdownError } from "../src/handlers.js";
import { createQueues, publish } from "../src/queues.js";

const Bucket = config.s3.bucket;
const dir = mkdtempSync(join(tmpdir(), "svi-test-"));
const running = new AbortController().signal;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
let good: Buffer; // 8 seconds, 1280x720, with sound

beforeAll(() => {
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=8", "-f", "lavfi", "-i", "sine=d=8",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-metadata", "location=+31.5204+074.3587/", join(dir, "good.mp4"));
  good = readFileSync(join(dir, "good.mp4"));
});
beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await closeClients();
});

async function stored(body: Buffer): Promise<string> {
  const video = await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: body.length });
  await s3.send(new PutObjectCommand({ Bucket, Key: originalKey(video.id), Body: body }));
  await transitionStatus(video.id, "uploading", "uploaded");
  return video.id;
}
const byQuality = async (id: string, q: string) => (await processing.listRenditions(id)).find((r) => r.quality === q)!;
const keysOf = async (Prefix: string) =>
  ((await s3.send(new ListObjectsV2Command({ Bucket, Prefix }))).Contents ?? []).map((o) => o.Key!);

/** Fetch a whole quality from storage, exactly as a player would find it. */
async function download(folder: string): Promise<string> {
  const target = mkdtempSync(join(dir, "hls-"));
  for (const Key of await keysOf(folder)) {
    const res = await s3.send(new GetObjectCommand({ Bucket, Key }));
    expect(res.CacheControl).toContain("immutable");
    writeFileSync(join(target, Key.slice(folder.length)), await res.Body!.transformToByteArray());
  }
  // Put the keys where the playlist looks for them, like our API does.
  const videoId = folder.split("/")[1]!;
  writeFileSync(join(target, "key0"), (await keys.getKey(videoId, 0))!);
  const playlist = join(target, "index.m3u8");
  writeFileSync(playlist, readFileSync(playlist, "utf8").replaceAll("../keys/0", "key0"));
  return join(target, "index.m3u8");
}
const ffprobe = (...args: string[]) =>
  execFileSync("ffprobe", ["-v", "error", "-allowed_extensions", "ALL", "-extension_picky", "0", "-of", "csv=p=0", ...args], { encoding: "utf8" }).trim();

describe("a normal video", () => {
  it("becomes ready, and every quality has the right size, length and cutting points", async () => {
    const id = await stored(good);
    await handlePrepare(id, running);
    const rows = await processing.listRenditions(id);
    expect(rows.map((r) => r.quality)).toEqual(["480p", "720p", "240p"]);
    for (const r of rows) await handleTranscode(r.id, running);
    expect(await getVideo(id)).toMatchObject({ status: "ready", width: 1280, height: 720 });

    for (const r of await processing.listRenditions(id)) {
      expect(r).toMatchObject({ status: "ready", progressPercent: 100, attempts: 1 });
      const playlist = await download(hlsOutputFolder(id, r.quality, r.outputId!));
      expect(ffprobe("-select_streams", "v", "-show_entries", "stream=width,height", playlist).split(/\s+/)[0]).toBe(`${r.width},${r.height}`);
      const text = readFileSync(playlist, "utf8");
      expect(text).toContain("#EXT-X-ENDLIST");
      // Cut at exactly the same moments in every quality, or switching would jump.
      expect([...text.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]))).toEqual([6, 2]);
      expect(r.codecs).toMatch(/^avc1\.\w+,mp4a\.40\.2$/);
      expect(r.peakBps).toBeGreaterThanOrEqual(r.averageBps!);
      const tags = ffprobe("-show_entries", "format_tags", playlist);
      expect(tags).not.toContain("31.52"); // the GPS position is gone
    }
    expect(existsSync(config.tempDir) ? readdirSync(config.tempDir) : []).toEqual([]);
  });

  it("the same job delivered twice at once is done once", async () => {
    const id = await stored(good);
    await handlePrepare(id, running);
    const r = await byQuality(id, "240p");
    await Promise.all([handleTranscode(r.id, running), handleTranscode(r.id, running)]);
    expect(await byQuality(id, "240p")).toMatchObject({ status: "ready", attempts: 1 });
    const { outputId } = await byQuality(id, "240p");
    for (const key of await keysOf(`videos/${id}/hls/`)) expect(key).toContain(outputId);
  });
});

describe("bad input", () => {
  it.each([
    ["random bytes", () => Buffer.alloc(300_000, "not a video")],
    ["an MP4 cut off before its index", () => good.subarray(0, good.length / 2)],
  ])("%s: fails at once, dead letter, no retry", async (_name, make) => {
    const id = await stored(make());
    await handlePrepare(id, running);
    expect(await getVideo(id)).toMatchObject({ status: "failed", prepareAttempts: 1 });
    const { rows } = await pgPool.query("SELECT topic FROM outbox_events");
    expect(rows).toEqual([{ topic: "dead_letter" }]);
  });

  it("a playlist disguised as a video can't make us call other servers", async () => {
    let calls = 0;
    const internal = createServer((_req, res) => (calls++, res.end("secret")));
    await new Promise<void>((r) => internal.listen(0, "127.0.0.1", r));
    const { port } = internal.address() as { port: number };
    const id = await stored(Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nhttp://127.0.0.1:${port}/secret.ts\n#EXT-X-ENDLIST\n`));
    await handlePrepare(id, running);
    internal.close();
    expect(calls).toBe(0);
    expect((await getVideo(id))?.status).toBe("failed");
  });

  it("refuses formats that aren't on our list, even if FFmpeg can read them", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x240:d=1", join(dir, "x.gif"));
    const id = await stored(readFileSync(join(dir, "x.gif")));
    await handlePrepare(id, running);
    expect((await getVideo(id))?.status).toBe("failed");
  });

  it("a missing original is retried, because storage may have a problem", async () => {
    const id = await stored(good);
    await s3.send(new DeleteObjectCommand({ Bucket, Key: originalKey(id) }));
    await handlePrepare(id, running);
    expect((await getVideo(id))?.status).toBe("uploaded");
    const { rows } = await pgPool.query("SELECT topic, available_at > now() AS delayed FROM outbox_events");
    expect(rows).toEqual([{ topic: "prepare", delayed: true }]);
  });
});

describe("leftovers in storage", () => {
  it("a finished job removes the folders of earlier attempts, and only those", async () => {
    const id = await stored(good);
    await handlePrepare(id, running);
    const leftover = hlsOutputFolder(id, "240p", crypto.randomUUID()) + "seg_00000.ts"; // from a crash
    const other = hlsOutputFolder(id, "480p", crypto.randomUUID()) + "seg_00000.ts"; // another quality
    for (const Key of [leftover, other]) await s3.send(new PutObjectCommand({ Bucket, Key, Body: "x" }));
    await handleTranscode((await byQuality(id, "240p")).id, running);
    const keys = await keysOf(`videos/${id}/hls/`);
    expect(keys).not.toContain(leftover);
    expect(keys).toContain(other);
    expect(keys.filter((k) => k.includes("/240p/"))).toHaveLength(3); // 2 segments + playlist
  });

  it("a worker that lost its job removes its own files, never the winner's", async () => {
    const id = await stored(good);
    await handlePrepare(id, running);
    const r = await byQuality(id, "240p");
    const zombie = handleTranscode(r.id, running);
    await expect.poll(async () => (await byQuality(id, "240p")).status).toBe("processing");
    await pgPool.query("UPDATE renditions SET heartbeat_at = now() - interval '2 minutes' WHERE id = $1", [r.id]);
    await processing.recoverSilent(60, config.retry);
    await Promise.all([zombie, handleTranscode(r.id, running)]);
    const { status, outputId } = await byQuality(id, "240p");
    expect(status).toBe("ready");
    const keys = await keysOf(`videos/${id}/hls/240p/`);
    expect(keys).toHaveLength(3);
    for (const key of keys) expect(key).toContain(outputId);
  });
});

describe("stopping", () => {
  it("a shutdown hands the job back without losing an attempt, and cleans up", async () => {
    const id = await stored(good);
    await handlePrepare(id, running);
    const r = await byQuality(id, "720p");
    const shutdown = new AbortController();
    setTimeout(() => shutdown.abort(new ShutdownError("test")), 150);
    await handleTranscode(r.id, shutdown.signal);
    expect(await byQuality(id, "720p")).toMatchObject({ status: "pending", attempts: 0, claimId: null });
    expect(readdirSync(config.tempDir)).toEqual([]);
    await handleTranscode(r.id, running);
    expect((await byQuality(id, "720p")).status).toBe("ready");
  });
});

describe("the queue", () => {
  it("messages go outbox → Redis → worker, and a duplicate waits only once", async () => {
    const queues = createQueues();
    await queues.prepare.obliterate({ force: true });
    const id = await stored(good);
    await outbox.add("prepare", [id], { executor: db });
    const send = (m: outbox.OutboxMessage[]) => publish(queues, m);
    await outbox.relay(send);
    await send([{ topic: "prepare", subjectId: id }]);
    expect(await queues.prepare.getWaitingCount()).toBe(1);

    const worker = new Worker("prepare", (job) => handlePrepare(job.data.id, running), {
      prefix: config.queuePrefix, connection: config.redis,
    });
    await new Promise((resolve) => worker.once("completed", resolve));
    expect((await getVideo(id))?.status).toBe("processing");
    await worker.close();
    await Promise.all(Object.values(queues).map((q) => q.close()));
  });
});
