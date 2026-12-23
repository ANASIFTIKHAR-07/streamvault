/**
 * transcribe.ts: the Module 6 job for one video.
 *
 *   original ─► sound, in pieces ─► Deepgram ─► words ─► lines ─► chunks + embeddings
 *                                                                 └─► chapters (Gemini)
 *
 * Like a transcode it's claimed, sends heartbeats and records failures in Postgres.
 * Every piece's words are saved in storage as soon as they arrive, so after a crash or a
 * pause the job continues where it stopped and never pays twice for the same audio.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  AiError,
  gemini,
  logger,
  processing,
  transcriptPieceKey,
  transcripts,
  type TranscriptStage,
} from "@streamvault/shared";
import { config } from "./config.js";
import { writeChapters } from "./chapters.js";
import { speechProvider, transcribe } from "./deepgram.js";
import { ShutdownError } from "./handlers.js";
import { MediaError, extractAudio, probeAudio } from "./media.js";
import { buildChunks, buildLines, mergePieces, planPieces, type Piece, type Word } from "./shapes.js";
import { originalUrl, readJson, writeJson } from "./storage.js";

class ClaimLostError extends Error {}

/** The outside world, replaceable in tests. */
export type Speech = (audio: Buffer, language: "ur" | "en", signal: AbortSignal) => Promise<{ words: Word[] }>;
type Deps = { speech: Speech; chapters: typeof writeChapters };
const real: Deps = { speech: transcribe, chapters: writeChapters };

export async function handleTranscribe(videoId: string, shutdown: AbortSignal, deps: Deps = real): Promise<void> {
  const claim = await transcripts.claim(videoId);
  if (!claim) return; // a duplicate message, done already, or deleted
  const language = claim.transcript.language;
  const log = logger.child({ videoId, job: "transcribe", attempt: claim.transcript.attempts });
  log.info({ language }, "transcript started");
  const started = Date.now();

  const lost = new AbortController();
  const signal = AbortSignal.any([shutdown, lost.signal]);
  let stage: TranscriptStage = "transcribing";
  const beat = async () => {
    try {
      if (!(await transcripts.heartbeat(claim, stage))) lost.abort(new ClaimLostError());
    } catch (err) {
      log.warn({ err }, "heartbeat not saved");
    }
  };
  const timer = setInterval(() => void beat(), config.heartbeatMs);
  const dir = join(config.tempDir, claim.claimId);

  try {
    await mkdir(dir, { recursive: true });
    const input = await originalUrl(videoId);
    const sound = await probeAudio(input, signal);
    const durationMs = claim.video.durationMs ?? sound.durationMs ?? 0;

    let words: Word[] = [];
    if (sound.hasAudio && durationMs > 0) {
      const pieces = planPieces(durationMs);
      const results: { piece: Piece; words: Word[] }[] = [];
      for (const piece of pieces) {
        results.push({ piece, words: await piecesWords(piece) });
        log.info({ piece: piece.index + 1, of: pieces.length }, "piece transcribed");
      }
      words = mergePieces(results);
    }

    stage = "indexing";
    await beat();
    const lines = buildLines(words);
    const chunks = buildChunks(lines);
    const vectors = chunks.length > 0 ? await gemini.embed(chunks.map((c) => c.text), signal) : [];
    const saved = await transcripts.saveIndex(claim, {
      lines,
      chunks: chunks.map((c, i) => ({ ...c, language, embedding: vectors[i]! })),
      provider: speechProvider(),
      wordCount: words.length,
    });
    if (!saved) throw new ClaimLostError();
    log.info({ words: words.length, lines: lines.length, chunks: chunks.length }, "subtitles and search ready");

    stage = "chapters";
    await beat();
    const list = await deps.chapters(lines, signal);
    if (await transcripts.complete(claim, list)) {
      log.info({ chapters: list.length, seconds: Math.round((Date.now() - started) / 1000) }, "transcript finished");
    }
  } catch (err) {
    if (lost.signal.aborted || err instanceof ClaimLostError) {
      log.warn("another worker has taken over: stopped");
    } else if (shutdown.aborted || err instanceof ShutdownError) {
      await transcripts.postpone(claim, 0, null);
      log.info("worker is stopping: transcript handed back");
    } else if (err instanceof AiError && err.kind === "busy") {
      // Not a failure: the service asked us to wait. The pieces done so far are kept.
      await transcripts.postpone(claim, err.retryAfterMs, `waiting: ${err.message}`);
      log.warn({ stage, reason: err.message, retryInMs: err.retryAfterMs }, "AI service busy: transcript postponed");
    } else {
      const failure = toFailure(err);
      await transcripts.fail(claim, failure, config.retry);
      log.warn(failure, "transcript failed");
    }
  } finally {
    clearInterval(timer);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  /** From storage if we already paid for it, otherwise from the speech service. */
  async function piecesWords(piece: Piece): Promise<Word[]> {
    const key = transcriptPieceKey(videoId, language, piece.fromMs, piece.toMs);
    const saved = await readJson<{ words: Word[] }>(key);
    if (saved) return saved.words;
    const file = join(dir, `piece-${piece.index}.ogg`);
    await extractAudio({ input: await originalUrl(videoId), fromMs: piece.fromMs, toMs: piece.toMs, output: file, signal });
    const { words } = await deps.speech(await readFile(file), language, signal);
    await writeJson(key, { provider: speechProvider(), piece, words });
    await rm(file, { force: true });
    return words;
  }
}

function toFailure(err: unknown): processing.Failure {
  if (err instanceof MediaError) return { permanent: err.permanent, message: err.message };
  if (err instanceof AiError) return { permanent: err.kind === "permanent", message: err.message };
  return { permanent: false, message: err instanceof Error ? err.message : String(err) };
}
