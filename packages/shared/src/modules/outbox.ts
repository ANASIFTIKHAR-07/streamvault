/**
 * outbox.ts: the bridge from Postgres to the job queue (ADR 0003 D1).
 *
 * Postgres and Redis can't share a transaction. So we write "please do X" into
 * Postgres, together with the change that caused it, and a relay in the worker
 * carries those rows to Redis, again and again until it works.
 */
import { and, inArray, isNull, lt, lte, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db, type DbOrTx } from "../db/index.js";
import { outboxEvents, type OutboxTopic } from "../db/schema.js";

export type OutboxMessage = { topic: OutboxTopic; subjectId: string };

/** `executor` is required: an event written outside a transaction defeats the purpose. */
export async function add(
  topic: OutboxTopic,
  subjectIds: string[],
  options: { executor: DbOrTx; delayMs?: number },
): Promise<void> {
  if (subjectIds.length === 0) return;
  const availableAt = sql`now() + ${options.delayMs ?? 0} * interval '1 millisecond'`;
  await options.executor
    .insert(outboxEvents)
    .values(subjectIds.map((subjectId) => ({ topic, subjectId, availableAt })));
}

/**
 * Take events that are due, hand them to `publish`, then mark them as published.
 *
 * If `publish` throws (Redis is down), everything rolls back and the rows wait. If we
 * crash AFTER publishing but before marking, they're published twice: at-least-once.
 * That's fine, because a worker must claim the work before doing it.
 *
 * SKIP LOCKED lets every worker run this loop at once: each takes different rows
 * instead of queueing up behind the same ones.
 */
export async function relay(
  publish: (messages: OutboxMessage[]) => Promise<void>,
  limit = 100,
): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(outboxEvents)
      .where(and(isNull(outboxEvents.publishedAt), lte(outboxEvents.availableAt, sql`now()`)))
      .orderBy(outboxEvents.availableAt, outboxEvents.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return 0;

    await publish(due.map(({ topic, subjectId }) => ({ topic, subjectId })));
    await tx
      .update(outboxEvents)
      .set({ publishedAt: sql`now()` })
      .where(inArray(outboxEvents.id, due.map((e) => e.id)));
    return due.length;
  });
}

/**
 * SQL condition: "nobody asked for this recently". Used to find work whose message got
 * lost AFTER it reached Redis, for example because Redis lost its data.
 */
export function neglected(topic: OutboxTopic, subject: AnyColumn, seconds: number): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${outboxEvents} e
    WHERE e.subject_id = ${subject} AND e.topic = ${topic}
      AND (e.published_at IS NULL OR e.published_at > now() - ${seconds} * interval '1 second')
  )`;
}

/** Published events are only history. Without this the table would grow forever. */
export async function deleteOld(days = 7): Promise<number> {
  const result = await db
    .delete(outboxEvents)
    .where(lt(outboxEvents.publishedAt, sql`now() - ${days} * interval '1 day'`));
  return result.rowCount ?? 0;
}
