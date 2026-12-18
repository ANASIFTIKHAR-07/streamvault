/**
 * service.ts: business rules for videos. No HTTP, no SQL.
 *
 * Every status change in the whole system must go through `transitionStatus`.
 * A plain UPDATE anywhere else would bypass both protection layers.
 */
import { canTransition } from "./state-machine.js";
import * as repo from "./repository.js";
import type { Video, VideoStatus } from "../../db/schema.js";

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
  title: string;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
};

export async function createVideo(input: CreateVideoInput): Promise<Video> {
  // New videos always start in "uploading" (the database default); callers can't choose.
  return repo.insertVideo(input);
}

export async function getVideo(id: string): Promise<Video | undefined> {
  if (!isUuid(id)) return undefined;
  return repo.findActiveVideoById(id);
}

/**
 * Move a video from `from` to `to`, safely under concurrency.
 *
 *   Layer 1 (code):     is from → to ever allowed?   No → reject, never touch the DB.
 *   Layer 2 (database): conditional UPDATE ... WHERE status = from.
 *                       0 rows → find out why: gone, or someone else moved it first.
 *
 * `failureReason` is stored when moving to "failed" and cleared on any other move
 * (e.g. a retry from failed → uploaded starts with a clean slate).
 */
export async function transitionStatus(
  videoId: string,
  from: VideoStatus,
  to: VideoStatus,
  options: { failureReason?: string } = {},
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
  const failureReason = to === "failed" ? (options.failureReason ?? "unknown") : null;
  const updated = await repo.updateStatusIfCurrent(videoId, from, to, failureReason);
  if (updated) {
    return { ok: true, video: updated };
  }

  // 0 rows matched. Why? (This read is only for a helpful answer; the decision
  // was already made atomically above, so it can't cause a race.)
  const current = await repo.findActiveVideoById(videoId);
  if (!current) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: false, reason: "conflict", currentStatus: current.status };
}

export async function deleteVideo(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  return repo.softDeleteVideo(id);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
