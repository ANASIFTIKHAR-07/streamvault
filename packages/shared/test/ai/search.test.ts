/**
 * INTEGRATION tests: hybrid search against real Postgres + pgvector. The embeddings are
 * made up (one direction per topic), so these test OUR query, not Google's model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testUser } from "../setup/owner.js";
import { access, closeClients, createVideo, pgPool, processing, search, transcripts, transitionStatus } from "../../src/index.js";

/** A vector pointing at "topic" n, with a little of topic m mixed in. */
const topic = (n: number, m = n, mix = 0) =>
  Array.from({ length: 768 }, (_, i) => (i === n ? 1 : i === m ? mix : 0));
const CLOSURES = 1, WEATHER = 2, EFFECTS = 3;

let owner: string, sara: string, stranger: string, mine: string, secret: string;

async function videoWith(ownerId: string, title: string, chunks: { text: string; embedding: number[]; language?: "en" | "ur" }[]) {
  const video = await createVideo({ ownerId, title, originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  await transitionStatus(video.id, "uploading", "uploaded");
  await processing.startProcessing(video.id, { durationMs: 600_000, width: 640, height: 360 });
  const claim = (await transcripts.claim(video.id))!;
  await transcripts.saveIndex(claim, {
    lines: chunks.map((c, i) => ({ lineNo: i, startMs: i * 45_000, endMs: i * 45_000 + 40_000, text: c.text })),
    chunks: chunks.map((c, i) => ({ chunkNo: i, firstLine: i, lastLine: i, startMs: i * 45_000, endMs: i * 45_000 + 40_000, language: c.language ?? "en", text: c.text, embedding: c.embedding })),
    provider: "fake",
    wordCount: 10,
  });
  return video.id;
}

beforeAll(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
  owner = await testUser("owner@test.local");
  sara = await testUser("sara@test.local");
  stranger = await testUser("stranger@test.local");
  mine = await videoWith(owner, "JavaScript basics", [
    { text: "Today the weather is sunny and warm.", embedding: topic(WEATHER) },
    { text: "A function that remembers variables from where it was created.", embedding: topic(CLOSURES) },
    { text: "Use the useEffect hook to run code after rendering.", embedding: topic(EFFECTS) },
    { text: "یہ فنکشن باہر کے ویری ایبلز یاد رکھتا ہے", embedding: topic(CLOSURES, EFFECTS, 0.3), language: "ur" },
  ]);
  secret = await videoWith(stranger, "Private course", [
    { text: "Closures are the secret of this private course.", embedding: topic(CLOSURES) },
  ]);
  await access.grant(mine, sara);
});
afterAll(closeClients);

const find = (userId: string, query: string, embedding: number[] | null, videoId?: string) =>
  search.searchChunks({ userId, query, embedding, videoId });

describe("hybrid search", () => {
  it("by meaning: finds the explanation although no word matches", async () => {
    const hits = await find(owner, "how do closures work", topic(CLOSURES));
    expect(hits[0]!.text).toContain("remembers variables");
    expect(hits.map((h) => h.text)).not.toContain("Today the weather is sunny and warm.");
  });

  it("by meaning, across languages: the Urdu explanation is found too", async () => {
    const hits = await find(owner, "closures", topic(CLOSURES));
    expect(hits.some((h) => h.text.startsWith("یہ فنکشن"))).toBe(true);
  });

  it("by words: finds an exact technical term, even without an embedding", async () => {
    const hits = await find(owner, "useEffect", null);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ matchedWords: true, startMs: 90_000 });
  });

  it("English words match their other forms ('render' finds 'rendering')", async () => {
    expect((await find(owner, "render", null))[0]?.text).toContain("rendering");
  });

  it("a chunk found by BOTH words and meaning ranks first", async () => {
    const hits = await find(owner, "useEffect hook", topic(EFFECTS, CLOSURES, 0.9));
    expect(hits[0]!.text).toContain("useEffect");
  });

  it("Urdu words are found as written", async () => {
    expect((await find(owner, "یاد رکھتا", null))[0]?.text).toContain("یاد رکھتا");
  });

  it("someone shared with sees the video; the owner of another never leaks into it", async () => {
    const forSara = await find(sara, "closures", topic(CLOSURES));
    expect(forSara.length).toBeGreaterThan(0);
    expect(forSara.every((h) => h.videoId === mine)).toBe(true);
  });

  it("a stranger finds only their own video, not the one shared with Sara", async () => {
    const hits = await find(stranger, "closures secret", topic(CLOSURES));
    expect(hits.map((h) => h.videoId)).toEqual([secret]);
  });

  it("asking for someone else's video by id gives nothing", async () => {
    expect(await find(sara, "closures", topic(CLOSURES), secret)).toEqual([]);
    expect(await find(sara, "closures", topic(CLOSURES), "not-a-uuid")).toEqual([]);
  });

  it("access taken away: gone from the results at once", async () => {
    await access.revoke(mine, sara);
    expect(await find(sara, "closures", topic(CLOSURES))).toEqual([]);
    await access.grant(mine, sara);
  });

  it("text that looks like SQL or search syntax is just text", async () => {
    await expect(find(owner, "'); DROP TABLE videos; -- & | !", null)).resolves.toEqual([]);
  });
});
