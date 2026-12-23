/** INTEGRATION tests: the transcript job's bookkeeping against real Postgres. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { testUser } from "../setup/owner.js";
import { closeClients, createVideo, pgPool, processing, transcripts, transitionStatus } from "../../src/index.js";

const policy = { maxAttempts: 3, baseDelayMs: 1000 };
const HD = { durationMs: 60_000, width: 1280, height: 720 };
const vector = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
});
afterAll(closeClients);

async function processingVideo(spokenLanguage: "ur" | "en" = "ur") {
  const video = await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1, spokenLanguage });
  await transitionStatus(video.id, "uploading", "uploaded");
  await processing.startProcessing(video.id, HD);
  return video.id;
}
const events = async () =>
  (await pgPool.query("SELECT subject_id, available_at > now() + interval '1 second' AS delayed FROM outbox_events WHERE topic = 'transcribe' ORDER BY id")).rows;
const index = {
  lines: [{ lineNo: 0, startMs: 0, endMs: 1_000, text: "hello" }],
  chunks: [{ chunkNo: 0, firstLine: 0, lastLine: 0, startMs: 0, endMs: 1_000, language: "en" as const, text: "hello", embedding: vector }],
  provider: "fake",
  wordCount: 1,
};

describe("the transcript job", () => {
  it("is created with the qualities, in the video's language, with its message", async () => {
    const id = await processingVideo("en");
    expect(await transcripts.find(id)).toMatchObject({ status: "pending", language: "en" });
    expect(await events()).toEqual([{ subject_id: id, delayed: false }]);
  });

  it("10 workers asking at once: exactly one gets it", async () => {
    const id = await processingVideo();
    const claims = await Promise.all(Array.from({ length: 10 }, () => transcripts.claim(id)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("subtitles and search are saved before the chapters", async () => {
    const id = await processingVideo();
    const claim = (await transcripts.claim(id))!;
    expect(await transcripts.saveIndex(claim, index)).toBe(true);
    expect(await transcripts.find(id)).toMatchObject({ status: "processing", stage: "chapters", wordCount: 1 });
    expect(await transcripts.listLines(id)).toHaveLength(1);
    const chapter = { chapterNo: 0, startMs: 0, endMs: 1_000, title: "Hi", summary: "s", topics: ["x"] };
    expect(await transcripts.complete(claim, [chapter])).toBe(true);
    expect(await transcripts.find(id)).toMatchObject({ status: "ready", stage: null, claimId: null });
    expect(await transcripts.listChapters(id)).toMatchObject([{ title: "Hi", topics: ["x"] }]);
  });

  it("a worker whose claim was taken over can't save anything", async () => {
    const id = await processingVideo();
    const old = (await transcripts.claim(id))!;
    await pgPool.query("UPDATE transcripts SET heartbeat_at = now() - interval '2 minutes' WHERE video_id = $1", [id]);
    expect(await transcripts.recoverSilent(60, policy)).toBe(1);
    expect(await transcripts.saveIndex(old, index)).toBe(false);
    expect(await transcripts.listLines(id)).toHaveLength(0);
  });

  it("a failure is retried later, then given up", async () => {
    const id = await processingVideo();
    for (let attempt = 1; attempt <= 3; attempt++) {
      const claim = (await transcripts.claim(id))!;
      await transcripts.fail(claim, { permanent: false, message: "network" }, policy);
    }
    expect(await transcripts.find(id)).toMatchObject({ status: "failed", attempts: 3, error: "network" });
    expect((await events()).filter((e) => e.delayed)).toHaveLength(2);
  });

  it('"the AI is busy" waits WITHOUT using up an attempt', async () => {
    const id = await processingVideo();
    for (let i = 0; i < 5; i++) {
      const claim = (await transcripts.claim(id))!;
      await transcripts.postpone(claim, 60_000, "busy");
    }
    expect(await transcripts.find(id)).toMatchObject({ status: "pending", attempts: 0 });
    expect((await events()).at(-1)!.delayed).toBe(true);
  });

  it("the owner can start it again with another language, but not while it runs", async () => {
    const id = await processingVideo("ur");
    const claim = (await transcripts.claim(id))!;
    expect(await transcripts.restart(id, "en")).toBe("busy");
    await transcripts.fail(claim, { permanent: true, message: "no key" }, policy);
    expect(await transcripts.restart(id, "en")).toBe("restarted");
    expect(await transcripts.find(id)).toMatchObject({ status: "pending", language: "en", attempts: 0, error: null });
    const { rows } = await pgPool.query("SELECT spoken_language FROM videos WHERE id = $1", [id]);
    expect(rows[0].spoken_language).toBe("en");
  });

  it("deleting a video removes everything said in it", async () => {
    const id = await processingVideo();
    const claim = (await transcripts.claim(id))!;
    await transcripts.saveIndex(claim, index);
    await pgPool.query("DELETE FROM videos WHERE id = $1", [id]);
    const { rows } = await pgPool.query("SELECT (SELECT count(*) FROM transcript_lines) + (SELECT count(*) FROM transcript_chunks) AS n");
    expect(Number(rows[0].n)).toBe(0);
  });

  it("the database refuses an embedding of the wrong length", async () => {
    const id = await processingVideo();
    const claim = (await transcripts.claim(id))!;
    const bad = { ...index, chunks: [{ ...index.chunks[0]!, embedding: [1, 2, 3] }] };
    await expect(transcripts.saveIndex(claim, bad)).rejects.toThrow();
  });
});
