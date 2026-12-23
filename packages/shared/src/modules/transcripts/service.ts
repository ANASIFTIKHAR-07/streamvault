/**
 * service.ts: the rules for turning a video's speech into text (Module 6).
 *
 *   pending ──claim──► processing ──► ready
 *      ▲          transcribing → indexing → chapters
 *      └── try again ──┴──► failed
 *
 * The same pattern as a rendition (processing/service.ts): Postgres decides, a queue
 * message is only a hint, and every write after the claim proves the claim is still ours.
 *
 * Two differences:
 *  - "The AI service is busy" isn't a failure. The job goes back to waiting WITHOUT
 *    losing an attempt, a little later (`postpone`).
 *  - Lines and chunks are saved BEFORE the chapters. If only the chapters fail,
 *    subtitles and search already work.
 */
import { randomUUID } from "node:crypto";
import { db, type DbOrTx } from "../../db/index.js";
import type { SpokenLanguage, Transcript, TranscriptStage, Video } from "../../db/schema.js";
import { logger } from "../../logger.js";
import * as outbox from "../outbox.js";
import type { Failure, RetryPolicy } from "../processing/service.js";
import { getVideo, lockVideo, setSpokenLanguage } from "../videos/service.js";
import * as repo from "./repository.js";

export type { NewChapter, NewChunk, NewLine } from "./repository.js";
export const find = (videoId: string) => repo.find(videoId);
export const listLines = (videoId: string) => repo.listLines(videoId);
export const listChapters = (videoId: string) => repo.listChapters(videoId);
export const linesBetween = repo.linesBetween;
export const chunksFor = repo.chunksFor;

const delayFor = (attempts: number, { baseDelayMs }: RetryPolicy) =>
  Math.round(baseDelayMs * 2 ** (attempts - 1) * (1 + Math.random() / 4));

/** Called when a video passed its file check, in the same transaction. */
export async function create(videoId: string, language: SpokenLanguage, tx: DbOrTx): Promise<void> {
  if (await repo.insert(videoId, language, tx)) {
    await outbox.add("transcribe", [videoId], { executor: tx });
  }
}

export type Claim = { transcript: Transcript; claimId: string; video: Video };

export async function claim(videoId: string): Promise<Claim | undefined> {
  const video = await getVideo(videoId);
  if (!video) return undefined; // deleted
  const claimId = randomUUID();
  const transcript = await repo.claim(videoId, claimId);
  return transcript && { transcript, claimId, video };
}

/** "Still alive, now doing X." False: the claim is gone, stop. */
export const heartbeat = (c: Claim, stage: TranscriptStage) => repo.heartbeat(c.video.id, c.claimId, stage);

/** Ends or changes a claim, only if it's still ours. */
async function withClaim(
  c: Pick<Claim, "claimId"> & { videoId: string },
  apply: (row: Transcript, tx: DbOrTx) => Promise<void>,
  staleSeconds?: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await repo.lockClaimed(c.videoId, c.claimId, tx, staleSeconds);
    if (!row) return false;
    await apply(row, tx);
    return true;
  });
}

/** Subtitles and search become available here. The claim stays: chapters come next. */
export async function saveIndex(
  c: Claim,
  index: { lines: repo.NewLine[]; chunks: repo.NewChunk[]; provider: string; wordCount: number },
): Promise<boolean> {
  return withClaim({ videoId: c.video.id, claimId: c.claimId }, async (_row, tx) => {
    await repo.replaceIndex(c.video.id, index.lines, index.chunks, tx);
    await repo.update(
      c.video.id,
      { provider: index.provider, wordCount: index.wordCount, stage: "chapters", heartbeatAt: new Date() },
      tx,
    );
  });
}

export async function complete(c: Claim, list: repo.NewChapter[]): Promise<boolean> {
  return withClaim({ videoId: c.video.id, claimId: c.claimId }, async (_row, tx) => {
    await repo.replaceChapters(c.video.id, list, tx);
    await repo.setReady(c.video.id, tx);
  });
}

export async function fail(c: Claim, failure: Failure, policy: RetryPolicy): Promise<boolean> {
  return withClaim({ videoId: c.video.id, claimId: c.claimId }, (row, tx) => failRow(row, failure, policy, tx));
}

async function failRow(row: Transcript, failure: Failure, policy: RetryPolicy, tx: DbOrTx): Promise<void> {
  if (failure.permanent || row.attempts >= policy.maxAttempts) {
    await repo.setFailed(row.videoId, failure.message, tx);
    return;
  }
  await repo.setPending(row.videoId, row.attempts, failure.message, tx);
  await outbox.add("transcribe", [row.videoId], { executor: tx, delayMs: delayFor(row.attempts, policy) });
}

/**
 * Give it back without losing an attempt: the worker is stopping, or an AI service said
 * "too many requests". `delayMs`: when to try again.
 */
export async function postpone(c: Claim, delayMs: number, reason: string | null): Promise<boolean> {
  return withClaim({ videoId: c.video.id, claimId: c.claimId }, async (row, tx) => {
    await repo.setPending(row.videoId, row.attempts - 1, reason, tx);
    await outbox.add("transcribe", [row.videoId], { executor: tx, delayMs });
  });
}

/** Take the job away from workers that went silent. A crash counts as an attempt. */
export async function recoverSilent(staleSeconds: number, policy: RetryPolicy): Promise<number> {
  let recovered = 0;
  for (const row of await repo.findSilent(staleSeconds, 100)) {
    const failure = { permanent: false, message: "the worker stopped responding" };
    const done = await withClaim(
      { videoId: row.videoId, claimId: row.claimId! },
      (locked, tx) => failRow(locked, failure, policy, tx),
      staleSeconds,
    );
    if (!done) continue;
    recovered++;
    logger.warn({ videoId: row.videoId }, "transcript: took over from a silent worker");
  }
  return recovered;
}

export async function redispatchNeglected(afterSeconds: number): Promise<number> {
  const ids = await repo.findNeglected(afterSeconds, 500);
  if (ids.length > 0) await db.transaction((tx) => outbox.add("transcribe", ids, { executor: tx }));
  return ids.length;
}

/**
 * The owner wants it done again: after a failure, or because the language was wrong.
 * Not while a worker is busy with it; that would waste money on two transcriptions.
 */
export async function restart(
  videoId: string,
  language: SpokenLanguage,
): Promise<"restarted" | "busy" | "not_found"> {
  return db.transaction(async (tx) => {
    await lockVideo(videoId, tx);
    const video = await getVideo(videoId, tx);
    if (!video || !["processing", "ready"].includes(video.status)) return "not_found";
    const row = await repo.find(videoId, tx);
    if (row?.status === "processing") return "busy";
    // The language belongs to the video; the transcript keeps a copy of what it used.
    await setSpokenLanguage(videoId, language, tx);
    if (!row) {
      await create(videoId, language, tx);
      return "restarted";
    }
    await repo.update(videoId, { status: "pending", stage: null, attempts: 0, error: null, language }, tx);
    await outbox.add("transcribe", [videoId], { executor: tx });
    return "restarted";
  });
}
