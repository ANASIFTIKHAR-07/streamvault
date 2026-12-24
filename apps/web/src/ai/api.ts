/** api.ts: the network calls for what is said in a video (Module 6). */
import { call } from "../http.js";

export type Chapter = { chapterNo: number; startMs: number; endMs: number; title: string; summary: string; topics: string[] };
export type TranscriptInfo = {
  status: "none" | "pending" | "processing" | "ready" | "failed";
  stage: "transcribing" | "indexing" | "chapters" | null;
  language: "ur" | "en";
  wordCount: number | null;
  error: string | null;
  chapters: Chapter[];
};
export type SearchResult = { videoId: string; videoTitle: string; startMs: number; text: string; matchedWords: boolean };
export type Answer = { covered: boolean; answer: string; citations: { startMs: number; quote: string }[] };
export type ViewerReport = {
  days: number;
  viewersChecked: number;
  summary: string;
  flagged: { label: string; email: string; reasons: string[] }[];
};

export const subtitlesUrl = (videoId: string) => `/api/videos/${videoId}/subtitles.vtt`;

export const getTranscript = (videoId: string, signal?: AbortSignal) =>
  call<TranscriptInfo>(`/videos/${videoId}/transcript`, { signal });

export const redoTranscript = (videoId: string, language: "ur" | "en") =>
  call(`/videos/${videoId}/transcript`, { body: { language } });

export async function searchSpeech(q: string, videoId?: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q, ...(videoId ? { videoId } : {}) });
  return (await call<{ results: SearchResult[] }>(`/search?${params}`, { signal })).results;
}

export const askVideo = (videoId: string, question: string) =>
  call<Answer>(`/videos/${videoId}/ask`, { body: { question }, timeoutMs: 60_000 });

export const getViewerReport = (videoId: string) =>
  call<ViewerReport>(`/videos/${videoId}/viewer-report`, { timeoutMs: 60_000 });

/** 83000 → "1:23", 3723000 → "1:02:03" */
export function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Urdu is written right to left. The browser then lays out the line the right way. */
export const direction = (text: string) => (/[\u0600-\u06FF]/.test(text) ? "rtl" : "ltr");

export type Line = { startMs: number; endMs: number; text: string };

/** The subtitles file, read back as lines: the transcript tab uses the same source as the player. */
export async function getLines(videoId: string, signal?: AbortSignal): Promise<Line[]> {
  const res = await fetch(subtitlesUrl(videoId), { signal });
  if (!res.ok) return [];
  return parseVtt(await res.text());
}

const toMs = (t: string) => {
  const [h, m, s] = t.split(":").map(Number) as [number, number, number];
  return Math.round(((h * 60 + m) * 60 + s) * 1000);
};

export function parseVtt(text: string): Line[] {
  const lines: Line[] = [];
  for (const block of text.replace(/\r/g, "").split(/\n\n+/)) {
    const rows = block.split("\n");
    const at = rows.findIndex((r) => r.includes("-->"));
    if (at < 0) continue;
    const [from, to] = rows[at]!.split("-->").map((x) => x.trim().split(" ")[0]!);
    lines.push({ startMs: toMs(from!), endMs: toMs(to!), text: rows.slice(at + 1).join(" ").trim() });
  }
  return lines;
}
