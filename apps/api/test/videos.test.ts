import { randomUUID } from "node:crypto";
import { closeClients, createVideo, pgPool, processing, transitionStatus } from "@streamvault/shared";
import { afterAll, beforeEach, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const app = await buildApp();
beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
});
afterAll(async () => {
  await app.close();
  await closeClients();
});

it("shows the progress of every quality, without internal details", async () => {
  const { id } = await createVideo({ title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  await transitionStatus(id, "uploading", "uploaded");
  await processing.startProcessing(id, { durationMs: 5000, width: 854, height: 480 });
  const [first] = await processing.listRenditions(id);
  const claim = await processing.claimRendition(first!.id);
  await processing.heartbeat(claim!, 42);

  expect((await app.inject(`/videos/${id}`)).json()).toEqual({
    videoId: id,
    title: "t",
    status: "processing",
    failureReason: null,
    durationMs: 5000,
    renditions: [
      { quality: "240p", status: "pending", progressPercent: 0 },
      { quality: "480p", status: "processing", progressPercent: 42 },
    ],
  });
});

it("answers 404 for unknown and malformed ids", async () => {
  for (const id of [randomUUID(), "nope"]) {
    expect((await app.inject(`/videos/${id}`)).statusCode).toBe(404);
  }
});
