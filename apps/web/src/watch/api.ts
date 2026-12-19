/** api.ts: the watch page's network calls. */
import { call } from "../http.js";
import type { Report } from "./reporter.js";

export const masterUrl = (videoId: string) => `/api/videos/${videoId}/play/master.m3u8`;

/** Ask for a playback ticket (a cookie). `takeOver` stops the account's other device. */
export const openPlayback = (videoId: string, takeOver: boolean, signal?: AbortSignal) =>
  call(`/videos/${videoId}/play`, { body: { takeOver }, signal });

/** 0 when unknown: not finding your position must never stop you from watching. */
export async function getPosition(videoId: string, signal: AbortSignal): Promise<number> {
  try {
    const path = `/videos/${videoId}/progress`;
    return (await call<{ positionMs: number }>(path, { signal, timeoutMs: 3_000 })).positionMs;
  } catch {
    signal.throwIfAborted();
    return 0;
  }
}

export const sendReport = (videoId: string, report: Report, leaving: boolean) =>
  call(`/videos/${videoId}/playback`, { body: report, keepalive: leaving });

export type Stats = {
  viewers: number;
  sessions: number;
  watchedMs: number;
  stalls: number;
  startupP50Ms: number | null;
  startupP95Ms: number | null;
};
export const getStats = (videoId: string) => call<Stats>(`/videos/${videoId}/stats`);

export type Viewer = { id: string; email: string };
export const listViewers = async (videoId: string) =>
  (await call<{ viewers: Viewer[] }>(`/videos/${videoId}/viewers`)).viewers;
export const addViewer = (videoId: string, email: string) =>
  call<Viewer>(`/videos/${videoId}/viewers`, { body: { email } });
export const removeViewer = (videoId: string, userId: string) =>
  call(`/videos/${videoId}/viewers/${userId}`, { method: "DELETE" });
