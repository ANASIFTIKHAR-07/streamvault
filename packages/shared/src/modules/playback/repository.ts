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

/** What each viewer of one video did lately: the facts behind "suspicious" (Module 6). */
export type ViewerFacts = {
  viewerId: string;
  sessions: number;
  days: number;
  watchedMs: number;
  seeks: number;
  errors: number;
  /** Sessions of this viewer that ran at the same time as another of theirs. */
  overlapping: number;
};

export async function readViewerFacts(videoId: string, days: number): Promise<ViewerFacts[]> {
  const result = await db.execute(sql`
    WITH recent AS (
      SELECT * FROM playback_events
      WHERE video_id = ${videoId} AND occurred_at > now() - make_interval(days => ${days}::int)
    ),
    sessions AS (
      SELECT viewer_id, session_id, min(occurred_at) AS started, max(occurred_at) AS ended
      FROM recent GROUP BY viewer_id, session_id
    ),
    overlapping AS (
      -- Two sessions of the same viewer overlapping in time = watching in two places
      SELECT a.viewer_id, count(DISTINCT a.session_id) AS n
      FROM sessions a JOIN sessions b
        ON a.viewer_id = b.viewer_id AND a.session_id <> b.session_id
       AND a.started < b.ended AND b.started < a.ended
      GROUP BY a.viewer_id
    )
    SELECT r.viewer_id,
           count(DISTINCT r.session_id) AS sessions,
           count(DISTINCT date_trunc('day', r.occurred_at)) AS days,
           coalesce(sum(r.value) FILTER (WHERE r.type = 'watched'), 0) AS watched_ms,
           count(*) FILTER (WHERE r.type = 'seek') AS seeks,
           count(*) FILTER (WHERE r.type = 'error') AS errors,
           coalesce(max(o.n), 0) AS overlapping
    FROM recent r LEFT JOIN overlapping o ON o.viewer_id = r.viewer_id
    GROUP BY r.viewer_id
  `);
  return (result.rows as Record<string, unknown>[]).map((row) => ({
    viewerId: row.viewer_id as string,
    sessions: Number(row.sessions),
    days: Number(row.days),
    watchedMs: Number(row.watched_ms),
    seeks: Number(row.seeks),
    errors: Number(row.errors),
    overlapping: Number(row.overlapping),
  }));
}
