/**
 * INTEGRATION tests for the transcribe job: real FFmpeg, storage and Postgres; the
 * speech service and Gemini are fakes, so nothing is paid and every reply is known.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import {
  AiError, closeClients, createVideo, gemini, originalKey, pgPool, processing, s3, transcriptPieceKey, transcripts, transitionStatus,
} from "@streamvault/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testUser } from "../../../packages/shared/test/setup/owner.js";
import { config } from "../src/config.js";
import { handleTranscribe, type Speech } from "../src/transcribe.js";
import { readJson } from "../src/storage.js";

const dir = mkdtempSync(join(tmpdir(), "svi-stt-"));
const running = new AbortController().signal;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
let withSound: Buffer, silent: Buffer;

beforeAll(() => {
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x240:r=10:d=6", "-f", "lavfi", "-i", "sine=d=6",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "sound.mp4"));
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x240:r=10:d=6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(dir, "silent.mp4"));
  withSound = readFileSync(join(dir, "sound.mp4"));
  silent = readFileSync(join(dir, "silent.mp4"));
});
beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
  vi.spyOn(gemini, "embed").mockImplementation(async (texts) => texts.map(() => Array.from({ length: 768 }, (_, i) => (i === 1 ? 1 : 0))));
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await closeClients();
});

async function videoWith(body: Buffer) {
  const video = await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: body.length, spokenLanguage: "en" });
  await s3.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: originalKey(video.id), Body: body }));
  await transitionStatus(video.id, "uploading", "uploaded");
  await processing.startProcessing(video.id, { durationMs: 6_000, width: 320, height: 240 });
  return video.id;
}

const said: Speech = async (audio, language) => {
  expect(audio.subarray(0, 4).toString()).toBe("OggS"); // the sound only, as Opus
  expect(language).toBe("en");
  return {
    words: [
      { text: "Closures", startMs: 500, endMs: 900 },
      { text: "remember", startMs: 950, endMs: 1_400 },
      { text: "variables.", startMs: 1_450, endMs: 2_000 },
    ],
  };
};
const chapters = async () => [{ chapterNo: 0, startMs: 500, endMs: 2_000, title: "Closures", summary: "s", topics: [] }];

describe("the transcribe job", () => {
  it("sound → words → subtitles, search and chapters; words saved so they're never paid for twice", async () => {
    const id = await videoWith(withSound);
    const speech = vi.fn(said);
    await handleTranscribe(id, running, { speech, chapters });

    expect(await transcripts.find(id)).toMatchObject({ status: "ready", wordCount: 3, provider: "deepgram/nova-3" });
    expect(await transcripts.listLines(id)).toMatchObject([{ startMs: 500, endMs: 2_000, text: "Closures remember variables." }]);
    expect(await transcripts.listChapters(id)).toHaveLength(1);
    const saved = await readJson<{ words: unknown[] }>(transcriptPieceKey(id, "en", 0, 6_000));
    expect(saved?.words).toHaveLength(3);

    // Again with another chapter writer: the words come from storage, not the speech service
    await transcripts.restart(id, "en");
    await handleTranscribe(id, running, { speech, chapters });
    expect(speech).toHaveBeenCalledTimes(1);
    expect((await transcripts.find(id))!.status).toBe("ready");
  });

  it("a video without sound is done at once, with no words and no AI calls", async () => {
    const id = await videoWith(silent);
    const speech = vi.fn(said);
    await handleTranscribe(id, running, { speech, chapters });
    expect(await transcripts.find(id)).toMatchObject({ status: "ready", wordCount: 0 });
    expect(speech).not.toHaveBeenCalled();
    expect(gemini.embed).not.toHaveBeenCalled();
  });

  it('"busy" from an AI service postpones without using up an attempt', async () => {
    const id = await videoWith(withSound);
    await handleTranscribe(id, running, { speech: async () => { throw new AiError("rate limited", "busy", 30_000); }, chapters });
    expect(await transcripts.find(id)).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("a wrong key is a permanent failure, explained to the owner", async () => {
    const id = await videoWith(withSound);
    await handleTranscribe(id, running, { speech: async () => { throw new AiError("Deepgram refused the key (401)", "permanent"); }, chapters });
    expect(await transcripts.find(id)).toMatchObject({ status: "failed", error: "Deepgram refused the key (401)" });
  });

  it("chapters failing after the index is saved: subtitles stay, the job retries", async () => {
    const id = await videoWith(withSound);
    await handleTranscribe(id, running, { speech: said, chapters: async () => { throw new AiError("bad JSON", "temporary"); } });
    expect(await transcripts.find(id)).toMatchObject({ status: "pending", attempts: 1 });
    expect(await transcripts.listLines(id)).toHaveLength(1);
  });

  it("the playback qualities don't wait for it", async () => {
    const id = await videoWith(withSound);
    const renditions = await processing.listRenditions(id);
    expect(renditions.every((r) => r.status === "pending")).toBe(true); // created together
    expect((await transcripts.find(id))!.status).toBe("pending"); // independent job
  });
});
