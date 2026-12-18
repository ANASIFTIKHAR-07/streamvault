/**
 * repository.ts: the ONLY place that reads or writes the `videos` table.
 *
 * Other modules never query this table directly (ADR 0001, D4); they call
 * videos/service.ts. No business rules here, only data access.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type DbOrTx } from "../../db/index.js";
import { videos, type NewVideo, type Video, type VideoStatus } from "../../db/schema.js";

export async function insertVideo(input: NewVideo, executor: DbOrTx = db): Promise<Video> {
  const [video] = await executor.insert(videos).values(input).returning();
  if (!video) throw new Error("insert returned no row"); // can't happen, but keeps types honest
  return video;
}

/** Find a video that hasn't been soft-deleted. */
export async function findActiveVideoById(
  id: string,
  executor: DbOrTx = db,
): Promise<Video | undefined> {
  const [video] = await executor
    .select()
    .from(videos)
    .where(and(eq(videos.id, id), isNull(videos.deletedAt)));
  return video;
}

/**
 * CONDITIONAL UPDATE (ADR 0001, D7): change the status ONLY IF it is still `from`.
 *
 *   UPDATE videos SET status = $to, ...
 *   WHERE id = $id AND status = $from AND deleted_at IS NULL
 *   RETURNING *;
 *
 * Checking and changing happen in ONE statement, so Postgres guarantees that
 * if two callers race, exactly one matches the WHERE and the other gets 0 rows.
 * Returns the updated video, or undefined if nothing matched.
 */
export async function updateStatusIfCurrent(
  id: string,
  from: VideoStatus,
  to: VideoStatus,
  failureReason: string | null,
  executor: DbOrTx = db,
): Promise<Video | undefined> {
  const [video] = await executor
    .update(videos)
    .set({
      status: to,
      failureReason,
      statusChangedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(videos.id, id), eq(videos.status, from), isNull(videos.deletedAt)))
    .returning();
  return video;
}

/** Soft delete (ADR 0001, D12): mark as deleted; a cleanup job removes files later. */
export async function softDeleteVideo(id: string): Promise<boolean> {
  const rows = await db
    .update(videos)
    .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(videos.id, id), isNull(videos.deletedAt)))
    .returning({ id: videos.id });
  return rows.length > 0;
}
