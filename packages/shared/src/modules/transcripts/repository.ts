/** repository.ts: the ONLY place that reads or writes the four transcript tables. */
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, type DbOrTx } from "../../db/index.js";
import {
  chapters,
  transcriptChunks,
  transcriptLines,
  transcripts,
  videos,
  type Chapter,
  type SpokenLanguage,
  type Transcript,
  type TranscriptChunk,
  type TranscriptLine,
  type TranscriptStage,
} from "../../db/schema.js";
import { neglected } from "../outbox.js";

const released = { claimId: null, heartbeatAt: null };
const secondsAgo = (s: number) => sql`now() - ${s} * interval '1 second'`;
const holds = (videoId: string, claimId: string) =>
  and(eq(transcripts.videoId, videoId), eq(transcripts.claimId, claimId));

export type NewLine = Omit<TranscriptLine, "videoId">;
export type NewChunk = Omit<TranscriptChunk, "videoId" | "searchWords">;
export type NewChapter = Omit<Chapter, "videoId">;

/** Creating it twice is fine: the second time does nothing. */
export async function insert(videoId: string, language: SpokenLanguage, tx: DbOrTx): Promise<boolean> {
  const rows = await tx
    .insert(transcripts)
    .values({ videoId, language })
    .onConflictDoNothing()
    .returning({ videoId: transcripts.videoId });
  return rows.length > 0;
}

export async function find(videoId: string, executor: DbOrTx = db): Promise<Transcript | undefined> {
  const [row] = await executor.select().from(transcripts).where(eq(transcripts.videoId, videoId));
  return row;
}

/** Atomic: of ten workers asking at once, one gets the row. */
export async function claim(videoId: string, claimId: string): Promise<Transcript | undefined> {
  const [row] = await db
    .update(transcripts)
    .set({
      status: "processing",
      stage: "transcribing",
      claimId,
      attempts: sql`${transcripts.attempts} + 1`,
      heartbeatAt: sql`now()`,
      startedAt: sql`now()`,
      error: null,
    })
    .where(and(eq(transcripts.videoId, videoId), eq(transcripts.status, "pending")))
    .returning();
  return row;
}

export async function heartbeat(videoId: string, claimId: string, stage: TranscriptStage): Promise<boolean> {
  const rows = await db
    .update(transcripts)
    .set({ heartbeatAt: sql`now()`, stage })
    .where(holds(videoId, claimId))
    .returning({ videoId: transcripts.videoId });
  return rows.length > 0;
}

export async function lockClaimed(
  videoId: string,
  claimId: string,
  tx: DbOrTx,
  staleSeconds?: number,
): Promise<Transcript | undefined> {
  const silent =
    staleSeconds === undefined ? undefined : lt(transcripts.heartbeatAt, secondsAgo(staleSeconds));
  const [row] = await tx
    .select()
    .from(transcripts)
    .where(and(holds(videoId, claimId), silent))
    .for("update");
  return row;
}

/** Replace lines and chunks in one go: readers see the old set or the new one, never half. */
export async function replaceIndex(
  videoId: string,
  lines: NewLine[],
  chunks: NewChunk[],
  tx: DbOrTx,
): Promise<void> {
  await tx.delete(transcriptLines).where(eq(transcriptLines.videoId, videoId));
  await tx.delete(transcriptChunks).where(eq(transcriptChunks.videoId, videoId));
  // In batches: Postgres accepts at most 65,535 values in one statement.
  for (let i = 0; i < lines.length; i += 2_000) {
    await tx.insert(transcriptLines).values(lines.slice(i, i + 2_000).map((l) => ({ ...l, videoId })));
  }
  for (let i = 0; i < chunks.length; i += 200) {
    await tx.insert(transcriptChunks).values(chunks.slice(i, i + 200).map((c) => ({ ...c, videoId })));
  }
}

export async function replaceChapters(videoId: string, list: NewChapter[], tx: DbOrTx): Promise<void> {
  await tx.delete(chapters).where(eq(chapters.videoId, videoId));
  if (list.length > 0) await tx.insert(chapters).values(list.map((c) => ({ ...c, videoId })));
}

export async function update(videoId: string, values: Partial<Transcript>, tx: DbOrTx): Promise<void> {
  await tx.update(transcripts).set(values).where(eq(transcripts.videoId, videoId));
}

export const setReady = (videoId: string, tx: DbOrTx) =>
  update(videoId, { ...released, status: "ready", stage: null, finishedAt: new Date() }, tx);

export const setFailed = (videoId: string, error: string, tx: DbOrTx) =>
  update(videoId, { ...released, status: "failed", error, finishedAt: new Date() }, tx);

export const setPending = (videoId: string, attempts: number, error: string | null, tx: DbOrTx) =>
  update(videoId, { ...released, status: "pending", stage: null, attempts, error }, tx);

export async function findSilent(staleSeconds: number, limit: number): Promise<Transcript[]> {
  return db
    .select()
    .from(transcripts)
    .where(and(eq(transcripts.status, "processing"), lt(transcripts.heartbeatAt, secondsAgo(staleSeconds))))
    .limit(limit);
}

/** Waiting transcripts that no message is asking for any more. */
export async function findNeglected(seconds: number, limit: number): Promise<string[]> {
  const rows = await db
    .select({ videoId: transcripts.videoId })
    .from(transcripts)
    .innerJoin(videos, eq(videos.id, transcripts.videoId))
    .where(
      and(
        eq(transcripts.status, "pending"),
        isNull(videos.deletedAt),
        neglected("transcribe", transcripts.videoId, seconds),
      ),
    )
    .orderBy(asc(transcripts.createdAt))
    .limit(limit);
  return rows.map((r) => r.videoId);
}

export async function listLines(videoId: string): Promise<TranscriptLine[]> {
  return db
    .select()
    .from(transcriptLines)
    .where(eq(transcriptLines.videoId, videoId))
    .orderBy(asc(transcriptLines.lineNo));
}

export async function listChapters(videoId: string): Promise<Chapter[]> {
  return db.select().from(chapters).where(eq(chapters.videoId, videoId)).orderBy(asc(chapters.chapterNo));
}

/** Lines firstLine..lastLine, for showing where in a chunk the match is. */
export async function linesBetween(videoId: string, first: number, last: number): Promise<TranscriptLine[]> {
  return db
    .select()
    .from(transcriptLines)
    .where(
      and(
        eq(transcriptLines.videoId, videoId),
        sql`${transcriptLines.lineNo} BETWEEN ${first} AND ${last}`,
      ),
    )
    .orderBy(asc(transcriptLines.lineNo));
}

export async function chunksFor(videoId: string, chunkNos: number[]) {
  if (chunkNos.length === 0) return [];
  return db
    .select({
      chunkNo: transcriptChunks.chunkNo,
      startMs: transcriptChunks.startMs,
      endMs: transcriptChunks.endMs,
      text: transcriptChunks.text,
    })
    .from(transcriptChunks)
    .where(and(eq(transcriptChunks.videoId, videoId), inArray(transcriptChunks.chunkNo, chunkNos)));
}
