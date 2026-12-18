/**
 * service.ts: the rules of uploading. No HTTP, no SQL, no raw S3 calls.
 *
 * THE KEY IDEA: Postgres and storage can't share one transaction, so a crash can
 * always land between them. Therefore:
 *   1. Changes inside Postgres (video + session) use ONE transaction.
 *   2. Every step that touches storage is safe to repeat.
 *   3. When in doubt, look at what storage really has before deciding.
 */
import { config } from "../../config.js";
import {
  createVideo,
  db,
  getVideo,
  logger,
  outbox,
  transitionStatus,
  type CreateVideoInput,
  type UploadSession,
  type Video,
  type VideoStatus,
} from "@streamvault/shared";
import { checkParts, countParts, expectedPartSize } from "./parts.js";
import * as repo from "./repository.js";
import * as storage from "./storage.js";

const nextExpiry = () => new Date(Date.now() + config.uploads.expiryMs);

type NotFound = { ok: false; reason: "not_found" };
/** The session already ended: completed, or expired. `status` says which. */
type Closed = { ok: false; reason: "upload_closed"; status: VideoStatus };
/** Storage has neither the parts nor the finished file. The user must start again. */
type Lost = { ok: false; reason: "upload_lost" };

// ── 1. Start ────────────────────────────────────────────────────────────────────

export type StartResult =
  | { ok: true; videoId: string; partSizeBytes: number; totalParts: number; expiresAt: Date }
  | { ok: false; reason: "file_too_large"; maxBytes: number };

export async function startUpload(input: CreateVideoInput): Promise<StartResult> {
  // Size check 1 of 3: the size the client CLAIMS.
  const { maxBytes, partBytes } = config.uploads;
  if (input.sizeBytes > maxBytes) return { ok: false, reason: "file_too_large", maxBytes };

  const totalParts = countParts(input.sizeBytes, partBytes);
  const expiresAt = nextExpiry();

  // Write down our intention BEFORE touching storage. If we crash after this, the
  // cleanup job finds the row. The other way round, storage would hold an upload
  // that nobody knows about.
  const video = await db.transaction(async (tx) => {
    const created = await createVideo(input, tx);
    await repo.insertSession(
      { videoId: created.id, partSizeBytes: partBytes, totalParts, expiresAt },
      tx,
    );
    return created;
  });

  const uploadId = await storage.startMultipart(video.id, input.contentType);
  await repo.saveS3UploadId(video.id, uploadId);

  return { ok: true, videoId: video.id, partSizeBytes: partBytes, totalParts, expiresAt };
}

// ── 2. Sign part URLs ───────────────────────────────────────────────────────────

export type SignedPart = { partNumber: number; sizeBytes: number; url: string };
export type SignResult =
  | { ok: true; parts: SignedPart[]; expiresAt: Date }
  | { ok: false; reason: "invalid_part_number"; totalParts: number }
  | NotFound
  | Closed
  | Lost;

export async function signParts(videoId: string, partNumbers: number[]): Promise<SignResult> {
  const found = await openSession(videoId);
  if (!found.ok) return found;
  const { video, session } = found;
  const uploadId = session.s3UploadId;
  if (!uploadId) return { ok: false, reason: "upload_lost" };

  // Size check 2 of 3: only the parts this file needs, each locked to its exact size.
  if (partNumbers.some((n) => n < 1 || n > session.totalParts)) {
    return { ok: false, reason: "invalid_part_number", totalParts: session.totalParts };
  }
  const parts = await Promise.all(
    [...new Set(partNumbers)].map(async (partNumber) => {
      const sizeBytes = expectedPartSize(video.sizeBytes, session.partSizeBytes, partNumber);
      const url = await storage.signPartUrl(videoId, uploadId, partNumber, sizeBytes);
      return { partNumber, sizeBytes, url };
    }),
  );
  return { ok: true, parts, expiresAt: session.expiresAt };
}

// ── 3. Progress (used to resume) ────────────────────────────────────────────────

export type ProgressResult =
  | {
      ok: true;
      video: Video;
      partSizeBytes: number;
      totalParts: number;
      uploadedParts: number[];
      expiresAt: Date;
    }
  | NotFound;

/** Which parts have arrived? Storage answers, because the API never saw them. */
export async function getProgress(videoId: string): Promise<ProgressResult> {
  const found = await load(videoId);
  if (!found) return { ok: false, reason: "not_found" };
  const { video, session } = found;

  const stored =
    video.status === "uploading" && session.s3UploadId
      ? await storage.listParts(videoId, session.s3UploadId)
      : undefined;
  return {
    ok: true,
    video,
    partSizeBytes: session.partSizeBytes,
    totalParts: session.totalParts,
    uploadedParts: (stored ?? []).map((p) => p.partNumber),
    expiresAt: session.expiresAt,
  };
}

// ── 4. Complete ─────────────────────────────────────────────────────────────────

export type CompleteResult =
  | { ok: true; videoId: string; status: VideoStatus }
  | { ok: false; reason: "parts_missing"; missingParts: number[] }
  | { ok: false; reason: "size_mismatch" }
  | NotFound
  | Closed
  | Lost;

/** Safe to call any number of times, also at the same moment. */
export async function completeUpload(videoId: string): Promise<CompleteResult> {
  // Opening also pushes the expiry forward, so the cleanup job can't interfere
  // while we are joining.
  const found = await openSession(videoId);
  if (!found.ok) {
    // Already completed? Then this is a retry: same answer as the first time.
    if (found.reason === "upload_closed" && found.status !== "expired") {
      return { ok: true, videoId, status: found.status };
    }
    return found;
  }
  const { video, session } = found;
  if (!session.s3UploadId) return { ok: false, reason: "upload_lost" };

  const stored = await storage.listParts(videoId, session.s3UploadId);
  const { missing, wrongSize } = checkParts(stored ?? [], video.sizeBytes, session.partSizeBytes);

  // Size check 3 of 3: the bytes that REALLY arrived.
  if (wrongSize.length > 0) {
    logger.warn({ videoId, wrongSize }, "upload rejected: size mismatch");
    if (await abandon(videoId, "size_mismatch", { onlyIfExpired: false })) {
      await purge(videoId).catch((err: unknown) =>
        logger.warn({ err, videoId }, "purge failed, cleanup job will retry"),
      );
    }
    return { ok: false, reason: "size_mismatch" };
  }

  if (stored && missing.length === 0) {
    const joined = await storage.joinParts(videoId, session.s3UploadId, stored);
    if (joined) return finish(videoId);
  }

  // Parts are gone or incomplete. Maybe an earlier "complete" already joined them
  // and crashed before updating Postgres: look for the finished file.
  if ((await storage.originalSize(videoId)) === video.sizeBytes) return finish(videoId);

  return stored && missing.length > 0
    ? { ok: false, reason: "parts_missing", missingParts: missing }
    : { ok: false, reason: "upload_lost" };
}

/** The file is in storage: record it. Session and video change together or not at all. */
async function finish(videoId: string): Promise<CompleteResult> {
  const won = await db.transaction(async (tx) => {
    if (!(await repo.markCompleted(videoId, tx))) return false;
    const moved = await transitionStatus(videoId, "uploading", "uploaded", { executor: tx });
    if (!moved.ok) throw new Error(`cannot finish upload ${videoId}: ${moved.reason}`); // rolls back
    // "Please process this video", in the same transaction: both are saved or neither.
    await outbox.add("prepare", [videoId], { executor: tx });
    return true;
  });
  if (won) {
    logger.info({ videoId }, "upload completed");
    return { ok: true, videoId, status: "uploaded" };
  }
  // Someone else ended this session a moment ago. Report what they decided.
  const video = await getVideo(videoId);
  if (!video) return { ok: false, reason: "not_found" };
  return video.status === "expired"
    ? { ok: false, reason: "upload_closed", status: video.status }
    : { ok: true, videoId, status: video.status };
}

// ── 5. Clean up abandoned uploads ───────────────────────────────────────────────

export type CleanupSummary = { expired: number; recovered: number; failed: number };

/** One pass. Runs on a timer (cleanup-job.ts); several copies at once are harmless. */
export async function cleanupUploads(limit = 100): Promise<CleanupSummary> {
  const summary: CleanupSummary = { expired: 0, recovered: 0, failed: 0 };
  for (const session of await repo.findSessionsToClean(limit)) {
    try {
      const outcome = await cleanOne(session);
      if (outcome !== "skipped") summary[outcome]++;
    } catch (err) {
      // One broken upload must not stop the others. Its row stays unpurged, so the
      // next run tries again.
      summary.failed++;
      logger.warn({ err, videoId: session.videoId }, "upload cleanup failed, will retry");
    }
  }
  return summary;
}

async function cleanOne({
  videoId,
  abortedAt,
}: UploadSession): Promise<"expired" | "recovered" | "skipped"> {
  if (!abortedAt) {
    // Joined, but the server crashed before saying so? Then finish it, don't delete it.
    const video = await getVideo(videoId);
    if (video && (await storage.originalSize(videoId)) === video.sizeBytes) {
      return (await finish(videoId)).ok ? "recovered" : "skipped";
    }
    if (!(await abandon(videoId, "upload_abandoned", { onlyIfExpired: true }))) return "skipped";
  }
  await purge(videoId);
  return "expired";
}

/** Decide in Postgres FIRST that the upload is dead; only then may files be deleted. */
async function abandon(
  videoId: string,
  reason: string,
  options: { onlyIfExpired: boolean },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await repo.markAborted(videoId, options, tx))) return false;
    const moved = await transitionStatus(videoId, "uploading", "expired", {
      failureReason: reason,
      executor: tx,
    });
    // not_found = the video was soft-deleted mid-upload; its parts must still go.
    if (!moved.ok && moved.reason !== "not_found") {
      throw new Error(`cannot expire upload ${videoId}: ${moved.reason}`); // rolls back
    }
    return true;
  });
}

async function purge(videoId: string): Promise<void> {
  await storage.purgeUpload(videoId);
  await repo.markPurged(videoId);
}

// ── Helpers ─────────────────────────────────────────────────────────────────────

async function load(
  videoId: string,
): Promise<{ video: Video; session: UploadSession } | undefined> {
  const video = await getVideo(videoId); // also rejects malformed ids
  if (!video) return undefined;
  const session = await repo.findSession(videoId);
  return session && { video, session };
}

/** Load an upload that can still continue, and record the activity (sliding expiry). */
async function openSession(
  videoId: string,
): Promise<{ ok: true; video: Video; session: UploadSession } | NotFound | Closed> {
  const video = await getVideo(videoId);
  if (!video) return { ok: false, reason: "not_found" };
  const session = await repo.touchSession(videoId, nextExpiry());
  if (session) return { ok: true, video, session };

  // Not open. Read again: it may have ended between the two queries above.
  const current = await load(videoId);
  if (!current) return { ok: false, reason: "not_found" };
  return { ok: false, reason: "upload_closed", status: current.video.status };
}
