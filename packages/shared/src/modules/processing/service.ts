/**
 * service.ts: the rules of processing. No FFmpeg and no Redis: the worker does the
 * heavy work and calls these functions to record what happened.
 *
 *   uploaded ──check──► processing (one row per quality) ──► ready
 *
 *   rendition:  pending ──claim──► processing ──► ready
 *                  ▲                   │
 *                  └── try again ──────┴──► failed ──► dead letter
 *
 * Postgres decides everything. A job from the queue is only a hint: "have a look at
 * this one". It may come late, twice, or after the work is done; the claim sorts it out.
 */
import { randomUUID } from "node:crypto";
import { db, type DbOrTx } from "../../db/index.js";
import type { Rendition, Video } from "../../db/schema.js";
import { logger } from "../../logger.js";
import * as outbox from "../outbox.js";
import {
  countPrepareAttempt,
  getVideo,
  lockVideo,
  resetPrepareAttempts,
  saveSourceInfo,
  transitionStatus,
  type SourceInfo,
} from "../videos/service.js";
import { planRenditions } from "./ladder.js";
import * as transcripts from "../transcripts/service.js";
import * as repo from "./repository.js";

export { planRenditions } from "./ladder.js";
export const listRenditions = (videoId: string) => repo.listByVideo(videoId);

export type { Output } from "./repository.js";

export type RetryPolicy = { maxAttempts: number; baseDelayMs: number };
export type Failure = { permanent: boolean; message: string };

/** 30s, 60s, 120s ... plus up to 25%, so jobs that failed together don't return together. */
function retryDelayMs(attempts: number, { baseDelayMs }: RetryPolicy): number {
  return Math.round(baseDelayMs * 2 ** (attempts - 1) * (1 + Math.random() / 4));
}

const givesUp = (failure: Failure, attempts: number, policy: RetryPolicy) =>
  failure.permanent || attempts >= policy.maxAttempts;

// ── Step 1: check the file and make a plan ──────────────────────────────────────

/** Undefined: nothing to do (already checked, or deleted). */
export async function beginPrepare(videoId: string): Promise<Video | undefined> {
  return countPrepareAttempt(videoId);
}

/** Status, plan and jobs are saved in ONE transaction. False if another worker did it. */
export async function startProcessing(videoId: string, source: SourceInfo): Promise<boolean> {
  return db.transaction(async (tx) => {
    const moved = await transitionStatus(videoId, "uploaded", "processing", { executor: tx });
    if (!moved.ok) return false;
    await saveSourceInfo(videoId, source, tx);
    await repo.upsertPlan(videoId, planRenditions(source.width, source.height), tx);
    const waiting = (await repo.listByVideo(videoId, tx)).filter((r) => r.status === "pending");
    await outbox.add("transcode", waiting.map((r) => r.id), { executor: tx });
    // Module 6: the speech is turned into text alongside the qualities. Same transaction,
    // so a video that is being processed always has its transcript job too.
    const video = await getVideo(videoId, tx);
    await transcripts.create(videoId, video!.spokenLanguage, tx);
    return true;
  });
}

export async function failPrepare(
  video: Video,
  failure: Failure,
  policy: RetryPolicy,
): Promise<"retrying" | "failed" | "ignored"> {
  return db.transaction(async (tx) => {
    if (!givesUp(failure, video.prepareAttempts, policy)) {
      const delayMs = retryDelayMs(video.prepareAttempts, policy);
      await outbox.add("prepare", [video.id], { executor: tx, delayMs });
      return "retrying";
    }
    const moved = await transitionStatus(video.id, "uploaded", "failed", {
      failureReason: failure.message,
      executor: tx,
    });
    if (!moved.ok) return "ignored";
    await outbox.add("dead_letter", [video.id], { executor: tx });
    return "failed";
  });
}

// ── Step 2: make one rendition ──────────────────────────────────────────────────

export type Claim = { rendition: Rendition; claimId: string; video: Video };

/** Undefined: someone else has it, it's finished, or the video was deleted. */
export async function claimRendition(id: string): Promise<Claim | undefined> {
  const existing = await repo.find(id);
  const video = existing && (await getVideo(existing.videoId));
  if (!video) return undefined;
  const claimId = randomUUID();
  const rendition = await repo.claim(id, claimId);
  return rendition && { rendition, claimId, video };
}

/** "I'm still alive." False: the claim is gone, so stop working on it. */
export async function heartbeat(claim: Claim, progressPercent: number): Promise<boolean> {
  return repo.heartbeat(claim.rendition.id, claim.claimId, progressPercent);
}

/** The folder that holds the valid segments, if there is one. */
export async function currentOutput(renditionId: string): Promise<string | null> {
  return (await repo.find(renditionId))?.outputId ?? null;
}

/** False if the claim was lost: the result is ignored. */
export async function completeRendition(claim: Claim, output: repo.Output): Promise<boolean> {
  return endClaim(claim.rendition, claim.claimId, async (row, tx) => {
    await repo.setReady(row.id, claim.claimId, output, tx);
  });
}

export async function failRendition(
  claim: Claim,
  failure: Failure,
  policy: RetryPolicy,
): Promise<boolean> {
  return endClaim(claim.rendition, claim.claimId, (row, tx) => fail(row, failure, policy, tx));
}

/** The worker is shutting down (a deploy). Not the job's fault, so no attempt is lost. */
export async function releaseRendition(claim: Claim): Promise<boolean> {
  return endClaim(claim.rendition, claim.claimId, async (row, tx) => {
    await repo.setPending(row.id, row.attempts - 1, null, tx);
    await outbox.add("transcode", [row.id], { executor: tx });
  });
}

/**
 * Everything that ends a claim goes through here.
 *
 * Why lock the VIDEO row first? Suppose 480p and 720p finish at the same moment. Each
 * transaction sees its own change but not the other's, so both conclude "one is still
 * missing" and the video never becomes ready. (The name for this is WRITE SKEW.) With
 * the lock, the second one waits, then sees the first one's result.
 */
async function endClaim(
  { id, videoId }: Pick<Rendition, "id" | "videoId">,
  claimId: string,
  apply: (row: Rendition, tx: DbOrTx) => Promise<void>,
  staleSeconds?: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockVideo(videoId, tx);
    const row = await repo.lockClaimed(id, claimId, tx, staleSeconds);
    if (!row) return false;
    await apply(row, tx);
    await settleVideo(videoId, tx);
    return true;
  });
}

async function fail(
  row: Rendition,
  failure: Failure,
  policy: RetryPolicy,
  tx: DbOrTx,
): Promise<void> {
  if (givesUp(failure, row.attempts, policy)) {
    await repo.setFailed(row.id, failure.message, tx);
    await outbox.add("dead_letter", [row.videoId], { executor: tx });
    return;
  }
  await repo.setPending(row.id, row.attempts, failure.message, tx);
  const delayMs = retryDelayMs(row.attempts, policy);
  await outbox.add("transcode", [row.id], { executor: tx, delayMs });
}

/** Is the video as a whole ready or failed now? Only the essential qualities count. */
async function settleVideo(videoId: string, tx: DbOrTx): Promise<void> {
  const essential = (await repo.listByVideo(videoId, tx)).filter((r) => r.essential);
  const broken = essential.find((r) => r.status === "failed");
  // "conflict" is normal here: the video was already ready or failed.
  if (broken) {
    await transitionStatus(videoId, "processing", "failed", {
      failureReason: `${broken.quality}: ${broken.error}`,
      executor: tx,
    });
  } else if (essential.every((r) => r.status === "ready")) {
    await transitionStatus(videoId, "processing", "ready", { executor: tx });
  }
}

// ── Recovery: runs every few seconds in every worker ────────────────────────────

/** Take work away from workers that went silent. A crash counts as a failed attempt. */
export async function recoverSilent(staleSeconds: number, policy: RetryPolicy): Promise<number> {
  let recovered = 0;
  for (const r of await repo.findSilent(staleSeconds, 100)) {
    const failure = { permanent: false, message: "the worker stopped responding" };
    const done = await endClaim(r, r.claimId!, (row, tx) => fail(row, failure, policy, tx), staleSeconds);
    if (!done) continue; // it finished or came back to life in the meantime
    recovered++;
    logger.warn({ renditionId: r.id, quality: r.quality }, "took over from a silent worker");
  }
  return recovered;
}

/** Ask again for work that is waiting in Postgres although no message mentions it. */
export async function redispatchNeglected(afterSeconds: number): Promise<number> {
  const { renditionIds, videoIds } = await repo.findNeglected(afterSeconds, 500);
  if (renditionIds.length + videoIds.length === 0) return 0;
  await db.transaction(async (tx) => {
    await outbox.add("transcode", renditionIds, { executor: tx });
    await outbox.add("prepare", videoIds, { executor: tx });
  });
  return renditionIds.length + videoIds.length;
}

/** A person decided to try again (after fixing the cause). */
export async function retryVideo(videoId: string): Promise<"restarted" | "nothing_failed" | "not_found"> {
  return db.transaction(async (tx) => {
    const video = await getVideo(videoId);
    if (!video) return "not_found";
    await lockVideo(videoId, tx);
    const moved = await transitionStatus(videoId, "failed", "uploaded", { executor: tx });
    if (moved.ok) {
      await resetPrepareAttempts(videoId, tx);
      await outbox.add("prepare", [videoId], { executor: tx });
      return "restarted";
    }
    // Watchable, but an extra quality failed: retry only that one.
    const ids = await repo.resetFailed(videoId, tx);
    await outbox.add("transcode", ids, { executor: tx });
    return ids.length > 0 ? "restarted" : "nothing_failed";
  });
}
