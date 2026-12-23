/** UNIT tests: from timed words to pieces, lines and chunks. No network, no database. */
import { describe, expect, it } from "vitest";
import { fitChapters } from "../src/chapters.js";
import { buildChunks, buildLines, mergePieces, planPieces, type Word } from "../src/shapes.js";

const w = (text: string, startMs: number, endMs = startMs + 300): Word => ({ text, startMs, endMs });

describe("pieces of audio", () => {
  it("covers the whole video, overlapping on both sides", () => {
    const pieces = planPieces(50 * 60_000, 20 * 60_000, 5_000);
    expect(pieces.map((p) => [p.keepFromMs, p.keepToMs])).toEqual([
      [0, 1_200_000],
      [1_200_000, 2_400_000],
      [2_400_000, 3_000_000],
    ]);
    expect(pieces[1]).toMatchObject({ fromMs: 1_195_000, toMs: 2_405_000 });
    expect(pieces[0]!.fromMs).toBe(0); // never before the start
    expect(pieces[2]!.toMs).toBe(3_000_000); // never after the end
  });

  it("a short video is one piece", () => {
    expect(planPieces(76_000)).toHaveLength(1);
  });

  it("a word on the border is counted once, and half-words at the edges are dropped", () => {
    const [a, b] = planPieces(40_000, 20_000, 5_000);
    // Piece a heard 0..25 s. The word at 19.9-20.3 s is whole in it; at 24.8 s a word is cut off.
    const fromA = [w("hello", 1_000), w("border", 19_900, 20_300), w("cut", 24_800, 25_000)];
    // Piece b heard 15..40 s, so its times are 15 s earlier. It also heard "border".
    const fromB = [w("start-half", 0, 200), w("border", 4_900, 5_300), w("end", 10_000)];
    const words = mergePieces([{ piece: b!, words: fromB }, { piece: a!, words: fromA }]);
    expect(words.map((x) => x.text)).toEqual(["hello", "border", "end"]);
    expect(words[2]).toEqual(w("end", 25_000));
  });
});

describe("lines (subtitles)", () => {
  it("starts a new line after a sentence, a pause, or when it gets too long", () => {
    const lines = buildLines([
      w("Today", 0), w("we", 400), w("learn", 800), w("closures.", 1_200),
      w("After", 1_600), w("a", 2_000),
      w("pause", 4_000), // 1.7 s of silence before this word
      ...Array.from({ length: 12 }, (_, i) => w("longword", 5_000 + i * 400)),
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      "Today we learn closures.",
      "After a",
      "pause longword longword longword longword",
      "longword longword longword longword", // a fifth would make 44 characters
      "longword longword longword longword",
    ]);
    expect(lines.every((l) => l.text.length <= 42)).toBe(true);
    expect(lines.map((l) => l.lineNo)).toEqual([0, 1, 2, 3, 4]);
    expect(lines[0]).toMatchObject({ startMs: 0, endMs: 1_500 });
  });

  it("knows how Urdu sentences end", () => {
    const lines = buildLines([w("یہ", 0), w("بہت", 400), w("اچھا", 800), w("ہے۔", 1_200), w("ٹھیک", 1_600)]);
    expect(lines.map((l) => l.text)).toEqual(["یہ بہت اچھا ہے۔", "ٹھیک"]);
  });

  it("no words, no lines", () => {
    expect(buildLines([])).toEqual([]);
  });
});

describe("chunks (search)", () => {
  const lines = Array.from({ length: 30 }, (_, i) => ({ lineNo: i, startMs: i * 5_000, endMs: i * 5_000 + 4_500, text: `line ${i}` }));

  it("about 45 seconds each, sharing their border line", () => {
    const chunks = buildChunks(lines, 45_000);
    expect(chunks[0]).toMatchObject({ firstLine: 0, lastLine: 8, startMs: 0, endMs: 44_500 });
    expect(chunks[1]!.firstLine).toBe(8);
    expect(chunks.at(-1)!.lastLine).toBe(29); // nothing lost at the end
    for (const c of chunks) expect(c.endMs - c.startMs).toBeLessThanOrEqual(45_000);
    expect(chunks.map((c) => c.chunkNo)).toEqual(chunks.map((_, i) => i));
  });

  it("a line longer than a chunk still becomes a chunk", () => {
    const long = [{ lineNo: 0, startMs: 0, endMs: 60_000, text: "x" }, { lineNo: 1, startMs: 60_000, endMs: 61_000, text: "y" }];
    expect(buildChunks(long, 45_000).map((c) => [c.firstLine, c.lastLine])).toEqual([[0, 0], [1, 1]]);
  });
});

describe("chapters proposed by the AI", () => {
  const lines = [0, 1, 2, 3].map((i) => ({ lineNo: i, startMs: i * 60_000, endMs: i * 60_000 + 50_000, text: "t" }));
  const ch = (firstLine: number, title = `c${firstLine}`) => ({ firstLine, title, summary: "s", topics: ["a", "a", " b "] });

  it("times come from real lines; invalid, duplicate and unordered proposals are fixed", () => {
    const fitted = fitChapters([ch(2), ch(99), ch(1), ch(2, "dup")], lines);
    expect(fitted.map((c) => [c.title, c.startMs, c.endMs])).toEqual([
      ["c1", 0, 120_000], // the first chapter always starts at the beginning
      ["c2", 120_000, 230_000], // the last one ends with the last line
    ]);
    expect(fitted[0]!.topics).toEqual(["a", "b"]);
  });

  it("nothing usable, no chapters", () => {
    expect(fitChapters([ch(42)], lines)).toEqual([]);
  });
});
