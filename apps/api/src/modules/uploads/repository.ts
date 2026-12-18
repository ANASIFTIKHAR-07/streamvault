/**
 * repository.ts: the ONLY place that reads or writes `upload_sessions`.
 *
 * A session is OPEN while completed_at and aborted_at are both NULL. Every change
 * that ends a session has "still open" in its WHERE, so if two callers race to end
 * the same one (complete vs cleanup), Postgres lets exactly one of them win.
 */
import { and, asc, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { db, type DbOrTx } from "../../db/index.js";
import { uploadSessions, type NewUploadSession, type UploadSession } from "../../db/schema.js";

const isOpen = and(isNull(uploadSessions.completedAt), isNull(uploadSessions.abortedAt));

export async function insertSession(input: NewUploadSession, executor: DbOrTx): Promise<void> {
  await executor.insert(uploadSessions).values(input);
}

export async function saveS3UploadId(videoId: string, s3UploadId: string): Promise<void> {
  await db.update(uploadSessions).set({ s3UploadId }).where(eq(uploadSessions.videoId, videoId));
}

export async function findSession(videoId: string): Promise<UploadSession | undefined> {
  const [session] = await db
    .select()
    .from(uploadSessions)
    .where(eq(uploadSessions.videoId, videoId));
  return session;
}

/** Record activity: push the expiry forward. Undefined if the session has ended. */
export async function touchSession(
  videoId: string,
  expiresAt: Date,
): Promise<UploadSession | undefined> {
  const [session] = await db
    .update(uploadSessions)
    .set({ expiresAt })
    .where(and(eq(uploadSessions.videoId, videoId), isOpen))
    .returning();
  return session;
}

export async function markCompleted(videoId: string, executor: DbOrTx): Promise<boolean> {
  const rows = await executor
    .update(uploadSessions)
    .set({ completedAt: sql`now()` })
    .where(and(eq(uploadSessions.videoId, videoId), isOpen))
    .returning({ videoId: uploadSessions.videoId });
  return rows.length > 0;
}

/** With `onlyIfExpired`, an upload that became active again is left alone. */
export async function markAborted(
  videoId: string,
  options: { onlyIfExpired: boolean },
  executor: DbOrTx,
): Promise<boolean> {
  const rows = await executor
    .update(uploadSessions)
    .set({ abortedAt: sql`now()` })
    .where(
      and(
        eq(uploadSessions.videoId, videoId),
        isOpen,
        options.onlyIfExpired ? lte(uploadSessions.expiresAt, sql`now()`) : undefined,
      ),
    )
    .returning({ videoId: uploadSessions.videoId });
  return rows.length > 0;
}

export async function markPurged(videoId: string): Promise<void> {
  await db
    .update(uploadSessions)
    .set({ purgedAt: sql`now()` })
    .where(and(eq(uploadSessions.videoId, videoId), isNotNull(uploadSessions.abortedAt)));
}

/** Open sessions past their expiry, plus aborted ones whose files aren't deleted yet. */
export async function findSessionsToClean(limit: number): Promise<UploadSession[]> {
  return db
    .select()
    .from(uploadSessions)
    .where(
      and(
        isNull(uploadSessions.completedAt),
        isNull(uploadSessions.purgedAt),
        or(isNotNull(uploadSessions.abortedAt), lte(uploadSessions.expiresAt, sql`now()`)),
      ),
    )
    .orderBy(asc(uploadSessions.expiresAt))
    .limit(limit);
}
