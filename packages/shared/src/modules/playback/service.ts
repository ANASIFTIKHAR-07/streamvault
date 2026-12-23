/** service.ts: what we remember about watching. */
import { db } from "../../db/index.js";
import type { PlaybackEventType } from "../../db/schema.js";
import { getVideo } from "../videos/service.js";
import * as repo from "./repository.js";

export { listPartitions, maintainPartitions } from "./partitions.js";
export type { VideoStats, ViewerFacts } from "./repository.js";

const DAY_MS = 24 * 3_600_000;

export type PlaybackReport = {
  viewerId: string;
  videoId: string;
  sessionId: string;
  positionMs: number;
  events: {
    seq: number;
    type: PlaybackEventType;
    at: number; // the viewer's clock, milliseconds since 1970
    positionMs: number;
    value?: number;
  }[];
};

/** The position and what happened since the last report, in one transaction. */
export async function record(report: PlaybackReport): Promise<"saved" | "not_found"> {
  const { viewerId, videoId, sessionId } = report;
  const video = await getVideo(videoId);
  if (!video) return "not_found";

  // Never trust the client's clock or numbers further than needed: a laptop set to 1970
  // would otherwise ask for a partition that doesn't exist.
  const now = Date.now();
  const clamp = (ms: number) => Math.min(ms, video.durationMs ?? ms);
  const events = report.events.map(({ at, positionMs, ...event }) => ({
    ...event,
    viewerId,
    videoId,
    sessionId,
    positionMs: clamp(positionMs),
    occurredAt: new Date(Math.abs(now - at) < DAY_MS ? at : now),
  }));
  await db.transaction(async (tx) => {
    await repo.saveProgress(viewerId, videoId, clamp(report.positionMs), tx);
    await repo.insertEvents(events, tx);
  });
  return "saved";
}

/** 0 if this viewer never watched it. */
export const getPosition = (viewerId: string, videoId: string) =>
  repo.findProgress(viewerId, videoId);

export const getStats = (videoId: string, days = 30) => repo.readStats(videoId, days);

/** Per viewer of one video: sessions, watch time, jumps, overlaps (Module 6). */
export const getViewerFacts = (videoId: string, days = 14) => repo.readViewerFacts(videoId, days);
