/**
 * partitions.ts: one table per month behind `playback_events`.
 *
 * An insert without a matching monthly table fails, so we always keep the next months
 * ready. Runs with every migration and every hour in the worker.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { logger } from "../../logger.js";

const MONTHS_AHEAD = 3;
const KEEP_MONTHS = 12;

const monthStart = (from: Date, offset: number) =>
  new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + offset, 1));
const tableFor = (month: Date) =>
  `playback_events_${month.toISOString().slice(0, 7).replace("-", "_")}`; // ..._2026_12

export async function maintainPartitions(now = new Date()): Promise<void> {
  const existing = new Set(await listPartitions());
  const oldest = tableFor(monthStart(now, -KEEP_MONTHS));
  // From last month (late events) to a few months ahead. Names sort like dates.
  const missing = Array.from({ length: MONTHS_AHEAD + 2 }, (_, i) => monthStart(now, i - 1)).filter(
    (month) => !existing.has(tableFor(month)),
  );
  const expired = [...existing].filter((name) => name < oldest);
  // Creating or dropping briefly locks the whole table, so do nothing on most runs.
  if (missing.length + expired.length === 0) return;

  await db.transaction(async (tx) => {
    // Several workers may get here together; one at a time, please.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('playback_events_partitions'))`);
    for (const month of missing) {
      const end = monthStart(month, 1);
      // Names and dates are made above, never from user input.
      await tx.execute(
        sql.raw(`CREATE TABLE IF NOT EXISTS ${tableFor(month)} PARTITION OF playback_events
          FOR VALUES FROM ('${month.toISOString()}') TO ('${end.toISOString()}')`),
      );
    }
    for (const name of expired) await tx.execute(sql.raw(`DROP TABLE IF EXISTS ${name}`));
  });
  logger.info({ created: missing.map(tableFor), dropped: expired }, "playback partitions updated");
}

export async function listPartitions(): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(sql`
    SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'playback_events'::regclass ORDER BY 1`);
  return rows.map((r) => r.name);
}
