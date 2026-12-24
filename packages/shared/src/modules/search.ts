/**
 * search.ts: "where is X said?" across the videos someone may watch (Module 6).
 *
 * HYBRID SEARCH: two searches, one result list.
 *   - by WORDS: finds `useEffect` exactly. Blind to meaning.
 *   - by MEANING (embeddings): finds "run code after the page loads". Blind to rare
 *     exact words such as names and code.
 * Each gives a ranking; we merge them with RECIPROCAL RANK FUSION: a chunk earns
 * 1 / (60 + its place) from each list. Places, not scores, because a word score and a
 * distance can't be compared. Being near the top of BOTH lists wins.
 *
 * SECURITY: "which videos may this person watch?" is part of the same SQL query, BEFORE
 * anything is ranked. Filtering afterwards could leak, or silently return too few.
 */
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { isUuid } from "./videos/service.js";

const RRF_K = 60; // the usual value: softens the difference between place 1 and place 2
const CANDIDATES = 40; // taken from each of the two lists before merging
/** Below this, "similar meaning" is mostly noise. Measured in the evaluation (ADR 0006). */
export const MIN_SIMILARITY = 0.55;

export type SearchHit = {
  videoId: string;
  videoTitle: string;
  chunkNo: number;
  startMs: number;
  endMs: number;
  firstLine: number;
  lastLine: number;
  text: string;
  score: number;
  matchedWords: boolean;
};

export type SearchRequest = {
  userId: string;
  query: string;
  /** The query's embedding. Null when the AI is unavailable: then words only. */
  embedding: number[] | null;
  /** Only this video. Without it: every video the user may watch. */
  videoId?: string;
  limit?: number;
};

export async function searchChunks(r: SearchRequest): Promise<SearchHit[]> {
  if (r.videoId && !isUuid(r.videoId)) return [];
  const limit = Math.min(r.limit ?? 10, 50);
  const onlyVideo = r.videoId ? sql`AND v.id = ${r.videoId}` : sql``;
  const vector = r.embedding ? `[${r.embedding.join(",")}]` : null;

  // A chunk can appear in a list only if its video is visible, and only one list is
  // needed when there's no embedding.
  const meaning = vector
    ? sql`
      SELECT video_id, chunk_no, row_number() OVER (ORDER BY distance) AS place
      FROM (
        SELECT c.video_id, c.chunk_no, c.embedding <=> ${vector}::vector AS distance
        FROM transcript_chunks c JOIN visible ON visible.id = c.video_id
        WHERE c.embedding <=> ${vector}::vector <= ${1 - MIN_SIMILARITY}
        ORDER BY c.embedding <=> ${vector}::vector
        LIMIT ${CANDIDATES}
      ) nearest`
    : sql`SELECT NULL::uuid AS video_id, NULL::int AS chunk_no, NULL::bigint AS place WHERE false`;

  return db.transaction(async (tx) => {
    // The HNSW index looks at a limited number of neighbours. With the access filter,
    // most of them could belong to videos we must skip, leaving too few. Iterative scan
    // tells it to keep looking until it has enough visible ones (pgvector 0.8+).
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    const result = await tx.execute(sql`
      WITH visible AS (
        SELECT v.id, v.title FROM videos v
        LEFT JOIN video_access a ON a.video_id = v.id AND a.user_id = ${r.userId}
        WHERE v.deleted_at IS NULL AND (v.owner_id = ${r.userId} OR a.user_id IS NOT NULL OR v.showcase) ${onlyVideo}
      ),
      query AS (
        -- English words reduced to their stem, and every word as written (Urdu)
        SELECT websearch_to_tsquery('english', ${r.query}) || websearch_to_tsquery('simple', ${r.query}) AS q
      ),
      words AS (
        SELECT c.video_id, c.chunk_no,
               row_number() OVER (ORDER BY ts_rank_cd(c.search_words, query.q) DESC) AS place
        FROM transcript_chunks c JOIN visible ON visible.id = c.video_id, query
        WHERE c.search_words @@ query.q
        ORDER BY ts_rank_cd(c.search_words, query.q) DESC
        LIMIT ${CANDIDATES}
      ),
      meaning AS (${meaning}),
      fused AS (
        SELECT video_id, chunk_no, sum(1.0 / (${RRF_K} + place)) AS score,
               bool_or(from_words) AS matched_words
        FROM (
          SELECT video_id, chunk_no, place, true AS from_words FROM words
          UNION ALL
          SELECT video_id, chunk_no, place, false FROM meaning
        ) both_lists
        GROUP BY video_id, chunk_no
      )
      SELECT f.video_id, visible.title, f.chunk_no, c.start_ms, c.end_ms, c.first_line,
             c.last_line, c.text, f.score, f.matched_words
      FROM fused f
      JOIN transcript_chunks c ON c.video_id = f.video_id AND c.chunk_no = f.chunk_no
      JOIN visible ON visible.id = f.video_id
      ORDER BY f.score DESC, c.start_ms
      LIMIT ${limit}
    `);
    return (result.rows as Record<string, unknown>[]).map((row) => ({
      videoId: row.video_id as string,
      videoTitle: row.title as string,
      chunkNo: Number(row.chunk_no),
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      firstLine: Number(row.first_line),
      lastLine: Number(row.last_line),
      text: row.text as string,
      score: Number(row.score),
      matchedWords: Boolean(row.matched_words),
    }));
  });
}
