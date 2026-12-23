/**
 * viewer-report.ts: "is anyone watching this video in an unusual way?" (Module 6)
 *
 * Code finds the FACTS with fixed rules; the AI only turns them into a few readable
 * sentences. So the AI can't accuse anyone of something that isn't in the numbers, and
 * the same data always flags the same viewers. It sees "Viewer A", never an email.
 *
 * Unusual is not guilty: a student rewatching a hard lesson looks like a scraper. The
 * report says what happened; the owner decides.
 */
import { z } from "zod";
import { gemini } from "./ai/gemini.js";
import * as playback from "./playback/service.js";

export const REPORT_DAYS = 14;

/** The rules. Each says WHY, in words the owner understands. */
export const RULES = {
  rewatches: 3, // watched more than 3 times the video's length
  overlapping: 1, // a session that ran at the same time as another of theirs
  sessions: 20, // opened the video more than 20 times
  seeksPerHour: 120, // jumps per hour of watching: copying, not learning
  errors: 30,
};

export type FlaggedViewer = { label: string; viewerId: string; reasons: string[]; facts: playback.ViewerFacts };
export type ViewerReport = { days: number; viewersChecked: number; flagged: FlaggedViewer[]; summary: string };

export function reasonsFor(f: playback.ViewerFacts, durationMs: number | null): string[] {
  const reasons: string[] = [];
  const hours = f.watchedMs / 3_600_000;
  if (durationMs && f.watchedMs > RULES.rewatches * durationMs) {
    reasons.push(`watched ${(f.watchedMs / durationMs).toFixed(1)} times the video's length`);
  }
  if (f.overlapping >= RULES.overlapping) reasons.push(`${f.overlapping} sessions ran at the same time as another`);
  if (f.sessions > RULES.sessions) reasons.push(`opened it ${f.sessions} times`);
  if (hours > 0.05 && f.seeks / hours > RULES.seeksPerHour) {
    reasons.push(`${Math.round(f.seeks / hours)} jumps per hour of watching`);
  }
  if (f.errors > RULES.errors) reasons.push(`${f.errors} playback errors`);
  return reasons;
}

export async function buildReport(videoId: string, durationMs: number | null): Promise<ViewerReport> {
  const facts = await playback.getViewerFacts(videoId, REPORT_DAYS);
  const flagged = facts
    .map((f) => ({ f, reasons: reasonsFor(f, durationMs) }))
    .filter((x) => x.reasons.length > 0)
    .sort((a, b) => b.reasons.length - a.reasons.length || b.f.watchedMs - a.f.watchedMs)
    .slice(0, 26)
    .map(({ f, reasons }, i) => ({ label: `Viewer ${String.fromCharCode(65 + i)}`, viewerId: f.viewerId, reasons, facts: f }));

  const base = { days: REPORT_DAYS, viewersChecked: facts.length, flagged };
  // Nothing unusual: no reason to pay for a sentence saying so.
  if (flagged.length === 0) return { ...base, summary: "Nothing unusual in the last 14 days." };

  const { summary } = await gemini.writeJson({
    instructions: `You write a short, neutral summary for a video's owner about viewers whose
playback was flagged by fixed rules. Use only the facts given. Refer to viewers by their label.
Don't accuse anyone: say what was observed and, where useful, one innocent and one worrying
explanation. At most 5 sentences, plain English.`,
    content: JSON.stringify({
      videoLengthMinutes: durationMs ? Math.round(durationMs / 60_000) : null,
      periodDays: REPORT_DAYS,
      viewersChecked: facts.length,
      flagged: flagged.map(({ label, reasons, facts: f }) => ({
        label,
        reasons,
        watchedMinutes: Math.round(f.watchedMs / 60_000),
        sessions: f.sessions,
        days: f.days,
      })),
    }),
    jsonSchema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
    parse: z.object({ summary: z.string().max(2_000) }),
    timeoutMs: 30_000,
  });
  return { ...base, summary };
}
