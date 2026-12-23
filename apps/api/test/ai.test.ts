/**
 * API tests for Module 6. Real Postgres, fake AI: these test who may see what, the
 * formats and the limits, without paying for a single call.
 */
import { randomUUID } from "node:crypto";
import { access, closeClients, createVideo, gemini, pgPool, processing, transcripts, transitionStatus } from "@streamvault/shared";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { forgetLimits, signedIn } from "./setup/client.js";

const app = await buildApp();
const owner = await signedIn(app);
const viewer = await signedIn(app, "viewer@test.local");
const stranger = await signedIn(app, "stranger@test.local");
const vec = Array.from({ length: 768 }, (_, i) => (i === 9 ? 1 : 0));
let videoId: string;

beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
  await forgetLimits();
  vi.spyOn(gemini, "embed").mockResolvedValue([vec]);
  const video = await createVideo({ ownerId: owner.userId, title: "Closures", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  videoId = video.id;
  await transitionStatus(videoId, "uploading", "uploaded");
  await processing.startProcessing(videoId, { durationMs: 120_000, width: 640, height: 360 });
  await transitionStatus(videoId, "processing", "ready");
  const claim = (await transcripts.claim(videoId))!;
  const lines = [
    { lineNo: 0, startMs: 1_200, endMs: 4_800, text: "Today we look at closures." },
    { lineNo: 1, startMs: 61_000, endMs: 65_000, text: "A closure --> remembers variables." },
  ];
  await transcripts.saveIndex(claim, {
    lines,
    chunks: [{ chunkNo: 0, firstLine: 0, lastLine: 1, startMs: 1_200, endMs: 65_000, language: "en", embedding: vec, text: lines.map((l) => l.text).join(" ") }],
    provider: "fake",
    wordCount: 9,
  });
  await transcripts.complete(claim, [{ chapterNo: 0, startMs: 1_200, endMs: 65_000, title: "Closures", summary: "What they are", topics: ["closures"] }]);
  await access.grant(videoId, viewer.userId);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await app.close();
  await closeClients();
});

describe("subtitles and chapters", () => {
  it("subtitles in WebVTT, for anyone who may watch", async () => {
    const res = await viewer.inject(`/videos/${videoId}/subtitles.vtt`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/vtt");
    expect(res.body).toBe(
      "WEBVTT\n\n00:00:01.200 --> 00:00:04.800\nToday we look at closures.\n\n" +
        "00:01:01.000 --> 00:01:05.000\nA closure → remembers variables.\n",
    );
  });

  it("status and chapters; internal errors only for the owner", async () => {
    const body = (await viewer.inject(`/videos/${videoId}/transcript`)).json();
    expect(body).toMatchObject({ status: "ready", language: "ur", wordCount: 9, error: null });
    expect(body.chapters).toEqual([{ chapterNo: 0, startMs: 1_200, endMs: 65_000, title: "Closures", summary: "What they are", topics: ["closures"] }]);
  });

  it("someone without access gets 404 everywhere, like a video that doesn't exist", async () => {
    for (const url of [`/videos/${videoId}/subtitles.vtt`, `/videos/${videoId}/transcript`, `/videos/${randomUUID()}/transcript`]) {
      expect((await stranger.inject(url)).statusCode).toBe(404);
    }
    expect((await stranger.post(`/videos/${videoId}/ask`, { question: "What is a closure?" })).statusCode).toBe(404);
  });

  it("only the owner can start it again, and only when it isn't running", async () => {
    expect((await viewer.post(`/videos/${videoId}/transcript`, { language: "en" })).statusCode).toBe(404);
    expect((await owner.post(`/videos/${videoId}/transcript`, { language: "fr" })).statusCode).toBe(400);
    expect((await owner.post(`/videos/${videoId}/transcript`, { language: "en" })).statusCode).toBe(202);
    await transcripts.claim(videoId);
    expect((await owner.post(`/videos/${videoId}/transcript`, { language: "ur" })).statusCode).toBe(409);
  });
});

describe("search", () => {
  it("jumps to the line that contains the word, not just the start of the piece", async () => {
    const { results } = (await viewer.inject(`/search?q=remembers&videoId=${videoId}`)).json();
    expect(results).toEqual([
      { videoId, videoTitle: "Closures", startMs: 61_000, text: "A closure --> remembers variables.", matchedWords: true },
    ]);
  });

  it("still works when the AI service is down (words only)", async () => {
    vi.spyOn(gemini, "embed").mockRejectedValue(new Error("down"));
    const { results } = (await owner.inject("/search?q=closures")).json();
    expect(results.length).toBe(1);
  });

  it("a stranger finds nothing", async () => {
    expect((await stranger.inject("/search?q=closures")).json()).toEqual({ results: [] });
  });

  it("rejects empty and huge queries", async () => {
    expect((await owner.inject("/search?q=a")).statusCode).toBe(400);
    expect((await owner.inject(`/search?q=${"x".repeat(201)}`)).statusCode).toBe(400);
  });
});

describe("questions", () => {
  it("answers with checked times", async () => {
    vi.spyOn(gemini, "writeJson").mockResolvedValue({ covered: true, answer: "It remembers variables.", citations: [{ piece: 1, quote: "remembers variables" }] } as never);
    const res = await viewer.post(`/videos/${videoId}/ask`, { question: "What does a closure do?" });
    expect(res.json()).toEqual({ covered: true, answer: "It remembers variables.", citations: [{ startMs: 61_000, quote: "remembers variables" }] });
  });

  it("is limited per person: 30 an hour", async () => {
    vi.spyOn(gemini, "writeJson").mockResolvedValue({ covered: false, answer: "", citations: [] } as never);
    for (let i = 0; i < 30; i++) await viewer.post(`/videos/${videoId}/ask`, { question: "closure?" });
    expect((await viewer.post(`/videos/${videoId}/ask`, { question: "closure?" })).statusCode).toBe(429);
    expect((await owner.post(`/videos/${videoId}/ask`, { question: "closure?" })).statusCode).toBe(200);
  });

  it("an AI outage is a clear 503, not a crash", async () => {
    const { AiError } = await import("@streamvault/shared");
    vi.spyOn(gemini, "writeJson").mockRejectedValue(new AiError("quota", "busy"));
    const res = await viewer.post(`/videos/${videoId}/ask`, { question: "What is a closure?" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "ai_busy" });
  });
});

describe("viewer report", () => {
  it("owner only; flags a viewer who watched in two places at once, by email", async () => {
    const event = (session: string, seq: number, at: string, type: string, value: number | null = null) =>
      pgPool.query(
        "INSERT INTO playback_events (session_id, seq, occurred_at, video_id, viewer_id, type, position_ms, value) VALUES ($1,$2,now() - $3::interval,$4,$5,$6,0,$7)",
        [session, seq, at, videoId, viewer.userId, type, value],
      );
    const [a, b] = [randomUUID(), randomUUID()];
    await event(a, 1, "30 minutes", "start");
    await event(a, 2, "5 minutes", "watched", 60_000);
    await event(b, 1, "20 minutes", "start");
    await event(b, 2, "10 minutes", "watched", 60_000);
    const spy = vi.spyOn(gemini, "writeJson").mockResolvedValue({ summary: "Viewer A watched in two places." } as never);

    expect((await viewer.inject(`/videos/${videoId}/viewer-report`)).statusCode).toBe(404);
    const report = (await owner.inject(`/videos/${videoId}/viewer-report`)).json();
    expect(report).toMatchObject({ viewersChecked: 1, summary: "Viewer A watched in two places." });
    expect(report.flagged).toEqual([{ label: "Viewer A", email: "viewer@test.local", reasons: ["2 sessions ran at the same time as another"] }]);
    // The AI saw a label and numbers, never who it is
    expect(JSON.stringify(spy.mock.calls[0])).not.toContain("viewer@test.local");
    expect(JSON.stringify(spy.mock.calls[0])).not.toContain(viewer.userId);
  });
});
