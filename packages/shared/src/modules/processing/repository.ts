/** repository.ts: the ONLY place that reads or writes `renditions`. */
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, type DbOrTx } from "../../db/index.js";
import { renditions, videos, type Rendition } from "../../db/schema.js";
import { neglected } from "../outbox.js";
import type { PlannedRendition } from "./ladder.js";

const released = { claimId: null, heartbeatAt: null, progressPercent: 0 };
const secondsAgo = (s: number) => sql`now() - ${s} * interval '1 second'`;

/** Create the rows. On a retry, rows that are ready are kept and failed ones restart. */
export async function upsertPlan(
  videoId: string,
  plan: PlannedRendition[],
  tx: DbOrTx,
): Promise<void> {
  await tx
    .insert(renditions)
    .values(plan.map((p) => ({ ...p, videoId })))
    .onConflictDoUpdate({
      target: [renditions.videoId, renditions.quality],
      set: { status: "pending", attempts: 0, error: null, finishedAt: null },
      setWhere: eq(renditions.status, "failed"),
    });
}

export async function listByVideo(videoId: string, executor: DbOrTx = db): Promise<Rendition[]> {
  return executor
    .select()
    .from(renditions)
    .where(eq(renditions.videoId, videoId))
    .orderBy(desc(renditions.essential), asc(renditions.bitrateKbps)); // most useful first
}

export async function find(id: string): Promise<Rendition | undefined> {
  const [row] = await db.select().from(renditions).where(eq(renditions.id, id));
  return row;
}

/** Atomic, like every status change: of ten workers asking at once, one gets a row. */
export async function claim(id: string, claimId: string): Promise<Rendition | undefined> {
  const [row] = await db
    .update(renditions)
    .set({
      status: "processing",
      claimId,
      attempts: sql`${renditions.attempts} + 1`,
      heartbeatAt: sql`now()`,
      startedAt: sql`now()`,
      progressPercent: 0,
      error: null,
    })
    .where(and(eq(renditions.id, id), eq(renditions.status, "pending")))
    .returning();
  return row;
}

/** Every write after the claim must prove it still holds the claim. */
const holds = (id: string, claimId: string) =>
  and(eq(renditions.id, id), eq(renditions.claimId, claimId));

export async function heartbeat(
  id: string,
  claimId: string,
  progressPercent: number,
): Promise<boolean> {
  const rows = await db
    .update(renditions)
    .set({ heartbeatAt: sql`now()`, progressPercent })
    .where(holds(id, claimId))
    .returning({ id: renditions.id });
  return rows.length > 0;
}

/** Lock the claimed row, to decide what happens to it. `staleSeconds`: only if silent. */
export async function lockClaimed(
  id: string,
  claimId: string,
  tx: DbOrTx,
  staleSeconds?: number,
): Promise<Rendition | undefined> {
  const silent =
    staleSeconds === undefined ? undefined : lt(renditions.heartbeatAt, secondsAgo(staleSeconds));
  const [row] = await tx
    .select()
    .from(renditions)
    .where(and(holds(id, claimId), silent))
    .for("update");
  return row;
}

/** What the player needs to know about a finished rendition. */
export type Output = { sizeBytes: number; peakBps: number; averageBps: number; codecs: string };

export async function setReady(
  id: string,
  outputId: string,
  output: Output,
  tx: DbOrTx,
): Promise<void> {
  await tx
    .update(renditions)
    .set({
      ...released,
      ...output,
      outputId,
      status: "ready",
      progressPercent: 100,
      finishedAt: sql`now()`,
    })
    .where(eq(renditions.id, id));
}

export async function setFailed(id: string, error: string, tx: DbOrTx): Promise<void> {
  await tx
    .update(renditions)
    .set({ ...released, status: "failed", error, finishedAt: sql`now()` })
    .where(eq(renditions.id, id));
}

export async function setPending(
  id: string,
  attempts: number,
  error: string | null,
  tx: DbOrTx,
): Promise<void> {
  await tx
    .update(renditions)
    .set({ ...released, status: "pending", attempts, error })
    .where(eq(renditions.id, id));
}

/** Give the failed qualities of a video a fresh start. Returns their ids. */
export async function resetFailed(videoId: string, tx: DbOrTx): Promise<string[]> {
  const rows = await tx
    .update(renditions)
    .set({ status: "pending", attempts: 0, error: null, finishedAt: null })
    .where(and(eq(renditions.videoId, videoId), eq(renditions.status, "failed")))
    .returning({ id: renditions.id });
  return rows.map((r) => r.id);
}

export async function findSilent(staleSeconds: number, limit: number): Promise<Rendition[]> {
  return db
    .select()
    .from(renditions)
    .where(
      and(
        eq(renditions.status, "processing"),
        lt(renditions.heartbeatAt, secondsAgo(staleSeconds)),
      ),
    )
    .limit(limit);
}

/** Waiting renditions and unchecked videos that no message is asking for any more. */
export async function findNeglected(
  seconds: number,
  limit: number,
): Promise<{ renditionIds: string[]; videoIds: string[] }> {
  const waiting = await db
    .select({ id: renditions.id })
    .from(renditions)
    .innerJoin(videos, eq(videos.id, renditions.videoId))
    .where(
      and(
        eq(renditions.status, "pending"),
        isNull(videos.deletedAt),
        neglected("transcode", renditions.id, seconds),
      ),
    )
    .orderBy(asc(renditions.createdAt))
    .limit(limit);
  const unchecked = await db
    .select({ id: videos.id })
    .from(videos)
    .where(
      and(
        inArray(videos.status, ["uploaded"]),
        isNull(videos.deletedAt),
        neglected("prepare", videos.id, seconds),
      ),
    )
    .limit(limit);
  return { renditionIds: waiting.map((r) => r.id), videoIds: unchecked.map((v) => v.id) };
}
