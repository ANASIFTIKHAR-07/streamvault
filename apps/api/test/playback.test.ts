/** INTEGRATION tests: what the player asks for, over HTTP. */
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import {
  closeClients, createVideo, hlsOutputFolder, originalKey, pgPool, playback, processing, s3, transitionStatus,
} from "@streamvault/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { prepareBucket } from "../src/scripts/prepare-bucket.js";

const app = await buildApp();
beforeAll(async () => {
  await playback.maintainPartitions();
  await prepareBucket();
});
beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events, playback_events CASCADE");
});
afterAll(async () => {
  await app.close();
  await closeClients();
});

async function processingVideo() {
  const { id } = await createVideo({ title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  await transitionStatus(id, "uploading", "uploaded");
  await processing.startProcessing(id, { durationMs: 60_000, width: 1920, height: 1080 });
  return id;
}
async function finish(videoId: string, quality: string) {
  const r = (await processing.listRenditions(videoId)).find((x) => x.quality === quality)!;
  const claim = (await processing.claimRendition(r.id))!;
  await processing.completeRendition(claim, { sizeBytes: 9, peakBps: 1_500_000, averageBps: 900_000, codecs: "avc1.64001f,mp4a.40.2" });
  return claim.claimId;
}

describe("master playlist", () => {
  it("lists exactly the qualities that are ready, and grows", async () => {
    const id = await processingVideo();
    const url = `/videos/${id}/master.m3u8`;
    expect((await app.inject(url)).statusCode).toBe(409);

    const output = await finish(id, "480p");
    const res = await app.inject(url);
    expect(res.headers["content-type"]).toContain("mpegurl");
    expect(res.headers["cache-control"]).toBe("public, max-age=5");
    expect(res.body).toBe(
      "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-INDEPENDENT-SEGMENTS\n" +
        '#EXT-X-STREAM-INF:BANDWIDTH=1500000,AVERAGE-BANDWIDTH=900000,RESOLUTION=854x480,CODECS="avc1.64001f,mp4a.40.2",NAME="480p"\n' +
        `${config.mediaBaseUrl}/videos/${id}/hls/480p/${output}/index.m3u8\n`,
    );
    await finish(id, "1080p");
    expect((await app.inject(url)).body.match(/STREAM-INF/g)).toHaveLength(2);
  });
  it("404 for an unknown video", async () => {
    expect((await app.inject(`/videos/${randomUUID()}/master.m3u8`)).statusCode).toBe(404);
  });
});

describe("storage access", () => {
  it("anyone may read segments; nobody may read originals or list files", async () => {
    const id = randomUUID();
    const segment = hlsOutputFolder(id, "480p", randomUUID()) + "seg_00000.ts";
    for (const Key of [segment, originalKey(id)]) {
      await s3.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key, Body: "x" }));
    }
    const read = (path: string) => fetch(`${config.mediaBaseUrl}/${path}`, { headers: { origin: config.web.origin } });
    const ok = await read(segment);
    expect([ok.status, ok.headers.get("access-control-allow-origin")]).toEqual([200, config.web.origin]);
    expect((await read(originalKey(id))).status).toBe(403);
    expect((await read("?list-type=2")).status).toBe(403);
    expect((await fetch(`${config.mediaBaseUrl}/${segment}`, { method: "PUT", body: "evil" })).status).toBe(403);
    await s3.send(new DeleteObjectCommand({ Bucket: config.s3.bucket, Key: segment }));
  });
});

describe("watching", () => {
  const viewer = { "x-viewer-id": randomUUID() };
  const send = (id: string, body: object, headers: Record<string, string> = viewer) =>
    app.inject({ method: "POST", url: `/videos/${id}/playback`, headers, payload: body });
  const position = async (id: string) =>
    (await app.inject({ url: `/videos/${id}/progress`, headers: viewer })).json().positionMs;

  it("saves the position and the events, and gives them back", async () => {
    const id = await processingVideo();
    expect(await position(id)).toBe(0);
    const events = [{ seq: 1, type: "start", at: Date.now(), positionMs: 0, value: 320 }];
    const res = await send(id, { sessionId: randomUUID(), positionMs: 42_000, events });
    expect(res.statusCode).toBe(204);
    expect(await position(id)).toBe(42_000);
    expect((await app.inject(`/videos/${id}/stats`)).json()).toMatchObject({ viewers: 1, startupP50Ms: 320 });
  });

  it("refuses nonsense", async () => {
    const id = await processingVideo();
    const good = { sessionId: randomUUID(), positionMs: 0, events: [] };
    expect((await send(id, good, {})).json()).toEqual({ error: "missing_viewer_id" });
    expect((await send(id, { ...good, positionMs: -1 })).statusCode).toBe(400);
    const event = { seq: 1, type: "hack", at: 0, positionMs: 0 };
    expect((await send(id, { ...good, events: [event] })).statusCode).toBe(400);
    expect((await send(randomUUID(), good)).statusCode).toBe(404);
    expect((await send("nope", good)).statusCode).toBe(404);
  });
});
