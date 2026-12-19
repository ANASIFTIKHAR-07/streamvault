/** repository.ts: the ONLY place that reads or writes watch_progress and playback_events. */
import { and, eq, sql } from "drizzle-orm";
import { db, type DbOrTx } from "../../db/index.js";
import { playbackEvents, watchProgress, type PlaybackEventType } from "../../db/schema.js";

export type NewEvent = typeof playbackEvents.$inferInsert;

/** UPSERT: insert the row, or overwrite it if this viewer already has one. One statement. */
export async function saveProgress(
  viewerId: string,
  videoId: string,
  positionMs: number,
  tx: DbOrTx,
): Promise<void> {
  await tx
    .insert(watchProgress)
    .values({ viewerId, videoId, positionMs })
    .onConflictDoUpdate({
      target: [watchProgress.viewerId, watchProgress.videoId],
      set: { positionMs, updatedAt: sql`now()` },
    });
}

export async function findProgress(viewerId: string, videoId: string): Promise<number> {
  const [row] = await db
    .select({ positionMs: watchProgress.positionMs })
    .from(watchProgress)
    .where(and(eq(watchProgress.viewerId, viewerId), eq(watchProgress.videoId, videoId)));
  return row?.positionMs ?? 0;
}

/** One statement for the whole batch. Events we already have are skipped. */
export async function insertEvents(events: NewEvent[], tx: DbOrTx): Promise<void> {
  if (events.length > 0) await tx.insert(playbackEvents).values(events).onConflictDoNothing();
}

export type VideoStats = {
  viewers: number;
  sessions: number;
  watchedMs: number;
  stalls: number;
  stalledMs: number;
  startupP50Ms: number | null;
  startupP95Ms: number | null;
};

/**
 * p50 = half of the viewers started faster than this; p95 = 95% did. We don't use the
 * average: one person with a broken connection would hide how it is for everyone else.
 */
export async function readStats(videoId: string, days: number): Promise<VideoStats> {
  const is = (type: PlaybackEventType) => sql`FILTER (WHERE ${playbackEvents.type} = ${type})`;
  const { value } = playbackEvents;
  const percentile = (p: number) =>
    sql<number | null>`round(percentile_cont(${p}::float8) WITHIN GROUP (ORDER BY ${value}) ${is("start")})::int`;
  const [row] = await db
    .select({
      viewers: sql<number>`count(DISTINCT ${playbackEvents.viewerId})::int`,
      sessions: sql<number>`count(DISTINCT ${playbackEvents.sessionId})::int`,
      watchedMs: sql`coalesce(sum(${value}) ${is("watched")}, 0)`.mapWith(Number),
      stalls: sql<number>`(count(*) ${is("stall")})::int`,
      stalledMs: sql`coalesce(sum(${value}) ${is("stall")}, 0)`.mapWith(Number),
      startupP50Ms: percentile(0.5),
      startupP95Ms: percentile(0.95),
    })
    .from(playbackEvents)
    .where(
      and(
        eq(playbackEvents.videoId, videoId),
        // Not only a filter: it tells Postgres which monthly tables it can skip.
        sql`${playbackEvents.occurredAt} > now() - ${days} * interval '1 day'`,
      ),
    );
  return row!;
}
