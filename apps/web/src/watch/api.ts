/** api.ts: the watch page's network calls. */
import { viewerId } from "./viewer.js";
import type { Report } from "./reporter.js";

export const masterUrl = (videoId: string) => `/api/videos/${videoId}/master.m3u8`;

/** 0 when unknown: not finding your position must never stop you from watching. */
export async function getPosition(videoId: string, signal: AbortSignal): Promise<number> {
  try {
    const res = await fetch(`/api/videos/${videoId}/progress`, {
      headers: { "x-viewer-id": viewerId() },
      signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
    });
    return res.ok ? ((await res.json()) as { positionMs: number }).positionMs : 0;
  } catch {
    signal.throwIfAborted();
    return 0;
  }
}

/** `keepalive` lets the request finish although the page is already closed. */
export async function sendReport(videoId: string, report: Report, leaving: boolean): Promise<void> {
  const res = await fetch(`/api/videos/${videoId}/playback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-viewer-id": viewerId() },
    body: JSON.stringify(report),
    keepalive: leaving,
  });
  if (!res.ok) throw new Error(`playback report: ${res.status}`);
}

export type Stats = {
  viewers: number;
  sessions: number;
  watchedMs: number;
  stalls: number;
  startupP50Ms: number | null;
  startupP95Ms: number | null;
};

export async function getStats(videoId: string): Promise<Stats | undefined> {
  const res = await fetch(`/api/videos/${videoId}/stats`).catch(() => undefined);
  return res?.ok ? ((await res.json()) as Stats) : undefined;
}
