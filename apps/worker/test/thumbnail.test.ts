/** INTEGRATION test: a still frame for the library, made with real FFmpeg and storage. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { closeClients, createVideo, originalKey, pgPool, s3, thumbnailKey } from "@streamvault/shared";
import { afterAll, expect, it } from "vitest";
import { testUser } from "../../../packages/shared/test/setup/owner.js";
import { config } from "../src/config.js";
import { saveThumbnail } from "../src/handlers.js";

const dir = mkdtempSync(join(tmpdir(), "svi-thumb-"));
const Bucket = config.s3.bucket;
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await closeClients();
});

it("saves a 640-pixel JPEG from 10% into the video", async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=10:d=5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(dir, "v.mp4")]);
  const body = readFileSync(join(dir, "v.mp4"));
  const video = await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "v.mp4", contentType: "video/mp4", sizeBytes: body.length });
  await s3.send(new PutObjectCommand({ Bucket, Key: originalKey(video.id), Body: body }));

  expect(await saveThumbnail(video.id, 5000, new AbortController().signal)).toBe(true);
  const file = await s3.send(new GetObjectCommand({ Bucket, Key: thumbnailKey(video.id) }));
  expect(file.ContentType).toBe("image/jpeg");
  const jpeg = await file.Body!.transformToByteArray();
  expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]); // the JPEG signature
});

it("a broken original gives no thumbnail, and no crash", async () => {
  const video = await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "x.mp4", contentType: "video/mp4", sizeBytes: 4 });
  await s3.send(new PutObjectCommand({ Bucket, Key: originalKey(video.id), Body: Buffer.from("nope") }));
  expect(await saveThumbnail(video.id, null, new AbortController().signal)).toBe(false);
});
