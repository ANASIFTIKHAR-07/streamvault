/**
 * service.ts: business rules for videos. No HTTP, no SQL.
 *
 * Every status change in the whole system must go through `transitionStatus`.
 * A plain UPDATE anywhere else would bypass both protection layers.
 */
import { canTransition } from "./state-machine.js";
import * as repo from "./repository.js";
import type { DbOrTx } from "../../db/index.js";
import type { SpokenLanguage, Video, VideoStatus } from "../../db/schema.js";

/**
 * Losing a race is NORMAL, not a crash, so we RETURN the outcome instead of
 * throwing. TypeScript forces every caller to handle each case.
 */
export type TransitionResult =
  | { ok: true; video: Video }
  | { ok: false; reason: "illegal_transition"; from: VideoStatus; to: VideoStatus } // a bug in the caller
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentStatus: VideoStatus }; // someone changed it first

export type CreateVideoInput = {
  ownerId: string;
  title: string;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  spokenLanguage?: SpokenLanguage; // what the speech is in; Urdu when not given
};

export async function createVideo(input: CreateVideoInput, executor?: DbOrTx): Promise<Video> {
  // New videos always start in "uploading" (the database default); callers can't choose.
  return repo.insertVideo(input, executor);
}

export async function getVideo(id: string, executor?: DbOrTx): Promise<Video | undefined> {
  if (!isUuid(id)) return undefined;
  return repo.findActiveVideoById(id, executor);
}

/**
 * Move a video from `from` to `to`, safely under concurrency.
 *
 *   Layer 1 (code):     is from → to ever allowed?   No → reject, never touch the DB.
 *   Layer 2 (database): conditional UPDATE ... WHERE status = from.
 *                       0 rows → find out why: gone, or someone else moved it first.
 *
 * `failureReason` is stored when moving to "failed" or "expired" and cleared on any
 * other move (e.g. a retry from failed → uploaded starts with a clean slate).
 *
 * Pass `executor` (an open transaction) to make the status change succeed or fail
 * together with other database writes.
 */
export async function transitionStatus(
  videoId: string,
  from: VideoStatus,
  to: VideoStatus,
  options: { failureReason?: string; executor?: DbOrTx } = {},
): Promise<TransitionResult> {
  // Layer 1: the state machine
  if (!canTransition(from, to)) {
    return { ok: false, reason: "illegal_transition", from, to };
  }
  // A malformed id can't exist. (Without this, Postgres would throw a uuid syntax error.)
  if (!isUuid(videoId)) {
    return { ok: false, reason: "not_found" };
  }

  // Layer 2: the atomic conditional update
  const endsBadly = to === "failed" || to === "expired";
  const failureReason = endsBadly ? (options.failureReason ?? "unknown") : null;
  const updated = await repo.updateStatusIfCurrent(videoId, from, to, failureReason, options.executor);
  if (updated) {
    return { ok: true, video: updated };
  }

  // 0 rows matched. Why? (This read is only for a helpful answer; the decision
  // was already made atomically above, so it can't cause a race.)
  const current = await repo.findActiveVideoById(videoId, options.executor);
  if (!current) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: false, reason: "conflict", currentStatus: current.status };
}

export async function deleteVideo(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  return repo.softDeleteVideo(id);
}

/** For the processing module, which works on videos inside its own transactions. */
export {
  countPrepareAttempt,
  lockVideo,
  resetPrepareAttempts,
  saveSourceInfo,
  setSpokenLanguage,
  setShowcase,
  type SourceInfo,
} from "./repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
