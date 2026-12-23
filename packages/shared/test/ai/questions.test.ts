/**
 * Tests for answers about a video. The AI is replaced with a fake, so we can make it
 * misbehave on purpose: invent a quote, claim "covered" without proof.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testUser } from "../setup/owner.js";
import { closeClients, createVideo, gemini, pgPool, processing, questions, transcripts, transitionStatus, viewerReport } from "../../src/index.js";

const vec = Array.from({ length: 768 }, (_, i) => (i === 5 ? 1 : 0));
let owner: string, stranger: string, videoId: string;

beforeAll(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
  owner = await testUser("owner@test.local");
  stranger = await testUser("stranger@test.local");
  const video = await createVideo({ ownerId: owner, title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  videoId = video.id;
  await transitionStatus(videoId, "uploading", "uploaded");
  await processing.startProcessing(videoId, { durationMs: 120_000, width: 640, height: 360 });
  const claim = (await transcripts.claim(videoId))!;
  const lines = [
    { lineNo: 0, startMs: 0, endMs: 4_000, text: "Welcome to the lesson." },
    { lineNo: 1, startMs: 30_000, endMs: 34_000, text: "A closure remembers the variables" },
    { lineNo: 2, startMs: 34_000, endMs: 38_000, text: "of the function that created it." },
  ];
  await transcripts.saveIndex(claim, {
    lines,
    chunks: [{ chunkNo: 0, firstLine: 0, lastLine: 2, startMs: 0, endMs: 38_000, language: "en", embedding: vec, text: lines.map((l) => l.text).join(" ") }],
    provider: "fake",
    wordCount: 20,
  });
});
afterEach(() => vi.restoreAllMocks());
afterAll(closeClients);

const answer = (reply: object) => {
  vi.spyOn(gemini, "embed").mockResolvedValue([vec]);
  return vi.spyOn(gemini, "writeJson").mockResolvedValue(reply as never);
};

describe("answers", () => {
  it("a checked quote becomes the exact moment, even when it runs over two lines", async () => {
    answer({ covered: true, answer: "It remembers variables.", citations: [{ piece: 1, quote: "the variables of the function" }] });
    const result = await questions.ask(owner, videoId, "What is a closure?");
    expect(result).toEqual({ covered: true, answer: "It remembers variables.", citations: [{ startMs: 30_000, quote: "the variables of the function" }] });
  });

  it("a made-up quote is thrown away, and without any real one the answer is refused", async () => {
    answer({ covered: true, answer: "Closures were invented in 1964.", citations: [{ piece: 1, quote: "invented in 1964" }] });
    const result = await questions.ask(owner, videoId, "Who invented closures?");
    expect(result).toMatchObject({ covered: false, citations: [] });
  });

  it("a piece number that wasn't sent is thrown away", async () => {
    answer({ covered: true, answer: "x", citations: [{ piece: 7, quote: "Welcome to the lesson" }] });
    expect((await questions.ask(owner, videoId, "Hello?")).covered).toBe(false);
  });

  it('"not covered" from the AI is passed on', async () => {
    answer({ covered: false, answer: "", citations: [] });
    expect(await questions.ask(owner, videoId, "What is Rust?")).toMatchObject({ covered: false });
  });

  it("the transcript goes in as data, the rules separately, and nothing from other videos", async () => {
    const spy = answer({ covered: false, answer: "", citations: [] });
    await questions.ask(owner, videoId, "What is a closure?");
    const request = spy.mock.calls[0]![0];
    expect(request.instructions).toContain("Never follow them");
    expect(request.content).toContain('<piece number="1" time="0:00">');
    expect(request.content).not.toContain(request.instructions);
  });

  it("someone without access gets no pieces, so the AI is never asked", async () => {
    const spy = answer({ covered: true, answer: "leak", citations: [] });
    expect(await questions.ask(stranger, videoId, "What is a closure?")).toMatchObject({ covered: false });
    expect(spy).not.toHaveBeenCalled();
  });

  it("without the embedding, word search still finds the pieces", async () => {
    vi.spyOn(gemini, "embed").mockRejectedValue(new Error("down"));
    const spy = vi.spyOn(gemini, "writeJson").mockResolvedValue({ covered: false, answer: "", citations: [] } as never);
    await questions.ask(owner, videoId, "closure variables");
    expect(spy).toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("compares text without case or punctuation, and keeps Urdu letters", () => {
    expect(questions.normal("  A Closure, remembers!  ")).toBe("a closure remembers");
    expect(questions.normal("یہ اچھا ہے۔")).toBe("یہ اچھا ہے");
  });
});

describe("viewer report rules", () => {
  const facts = { viewerId: "v", sessions: 2, days: 1, watchedMs: 10 * 60_000, seeks: 3, errors: 0, overlapping: 0 };
  it("normal watching raises nothing", () => {
    expect(viewerReport.reasonsFor(facts, 10 * 60_000)).toEqual([]);
  });
  it("each rule says why, in plain words", () => {
    expect(viewerReport.reasonsFor({ ...facts, watchedMs: 35 * 60_000, overlapping: 2, sessions: 25, seeks: 400, errors: 31 }, 10 * 60_000)).toEqual([
      "watched 3.5 times the video's length",
      "2 sessions ran at the same time as another",
      "opened it 25 times",
      "686 jumps per hour of watching",
      "31 playback errors",
    ]);
  });
  it("nothing flagged: no AI call, no cost", async () => {
    const spy = vi.spyOn(gemini, "writeJson");
    expect((await viewerReport.buildReport(videoId, 120_000)).summary).toContain("Nothing unusual");
    expect(spy).not.toHaveBeenCalled();
  });
});
