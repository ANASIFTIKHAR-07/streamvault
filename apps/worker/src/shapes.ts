/**
 * shapes.ts: turning timed words into the three shapes we store. Pure functions: no
 * network, no database, so every rule here is tested directly (test/shapes.test.ts).
 *
 *   audio ─► pieces ─► words with times ─► lines (subtitles) ─► chunks (search)
 */

export type Word = { text: string; startMs: number; endMs: number };
export type Line = { lineNo: number; startMs: number; endMs: number; text: string };
export type Chunk = { chunkNo: number; firstLine: number; lastLine: number; startMs: number; endMs: number; text: string };

// ── Pieces of audio ───────────────────────────────────────────────────────────────

/**
 * Each piece is sent to the speech service on its own: if piece 7 fails, only piece 7
 * is repeated, and a 5-hour video never becomes one giant request.
 *
 * Pieces OVERLAP by a few seconds on both sides, so a word cut in half at a border is
 * complete in one of them. Afterwards each piece keeps only the words in its own part
 * (`keepFrom` to `keepTo`): the half-words at its edges fall outside and are dropped.
 */
export type Piece = { index: number; fromMs: number; toMs: number; keepFromMs: number; keepToMs: number };

export const PIECE_MS = 20 * 60_000;
export const OVERLAP_MS = 5_000;

export function planPieces(durationMs: number, pieceMs = PIECE_MS, overlapMs = OVERLAP_MS): Piece[] {
  const pieces: Piece[] = [];
  for (let index = 0, keepFromMs = 0; keepFromMs < durationMs; index++, keepFromMs += pieceMs) {
    const keepToMs = Math.min(keepFromMs + pieceMs, durationMs);
    pieces.push({
      index,
      keepFromMs,
      keepToMs,
      fromMs: Math.max(0, keepFromMs - overlapMs),
      toMs: Math.min(durationMs, keepToMs + overlapMs),
    });
  }
  return pieces;
}

/**
 * Words come back with times relative to their piece. Shift them to the video's time,
 * keep each piece's own part, and join everything in order. A word belongs to the piece
 * that holds its MIDDLE, so no word is counted twice or lost.
 */
export function mergePieces(results: { piece: Piece; words: Word[] }[]): Word[] {
  const all: Word[] = [];
  for (const { piece, words } of [...results].sort((a, b) => a.piece.index - b.piece.index)) {
    for (const w of words) {
      const startMs = w.startMs + piece.fromMs;
      const endMs = Math.max(startMs, w.endMs + piece.fromMs);
      const middle = (startMs + endMs) / 2;
      if (middle >= piece.keepFromMs && middle < piece.keepToMs) all.push({ text: w.text, startMs, endMs });
    }
  }
  return all;
}

// ── Lines: what fits on the screen at once ────────────────────────────────────────

export const LINE = { maxChars: 42, maxMs: 6_000, pauseMs: 800 };
const SENTENCE_END = /[.!?؟۔]$/; // ۔ and ؟ end Urdu sentences

/** A new line after a sentence, a pause, or when it's too long to read in time. */
export function buildLines(words: Word[], rules = LINE): Line[] {
  const lines: Line[] = [];
  let current: Word[] = [];
  const close = () => {
    if (current.length === 0) return;
    lines.push({
      lineNo: lines.length,
      startMs: current[0]!.startMs,
      endMs: current.at(-1)!.endMs,
      text: current.map((w) => w.text).join(" "),
    });
    current = [];
  };
  for (const word of words) {
    const last = current.at(-1);
    if (last) {
      const chars = current.reduce((n, w) => n + w.text.length + 1, 0) + word.text.length;
      const tooLong = chars > rules.maxChars || word.endMs - current[0]!.startMs > rules.maxMs;
      const pause = word.startMs - last.endMs > rules.pauseMs;
      if (tooLong || pause) close();
    }
    current.push(word);
    if (SENTENCE_END.test(word.text) && current.length >= 3) close();
  }
  close();
  return lines;
}

// ── Chunks: what search looks at ──────────────────────────────────────────────────

/**
 * About 45 seconds of speech each. Too short and a piece has no context ("he calls it
 * here"); too long and one piece holds ten topics, so its meaning gets blurry and a
 * match sends the viewer to the wrong minute.
 *
 * Neighbours share their border line, so a sentence on the border can be found from
 * both sides.
 */
export const CHUNK_MS = 45_000;

export function buildChunks(lines: Line[], targetMs = CHUNK_MS): Chunk[] {
  const chunks: Chunk[] = [];
  let first = 0;
  while (first < lines.length) {
    let last = first;
    while (last + 1 < lines.length && lines[last + 1]!.endMs - lines[first]!.startMs <= targetMs) last++;
    const part = lines.slice(first, last + 1);
    chunks.push({
      chunkNo: chunks.length,
      firstLine: lines[first]!.lineNo,
      lastLine: lines[last]!.lineNo,
      startMs: part[0]!.startMs,
      endMs: part.at(-1)!.endMs,
      text: part.map((l) => l.text).join(" "),
    });
    if (last + 1 >= lines.length) break;
    first = last > first ? last : last + 1; // overlap by one line, but always move on
  }
  return chunks;
}
