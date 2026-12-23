/**
 * vtt.ts: subtitles in WebVTT, the format browsers show under a <video> by themselves.
 *
 *   WEBVTT
 *
 *   00:00:01.200 --> 00:00:04.800
 *   Today we look at closures.
 */
type Line = { startMs: number; endMs: number; text: string };

export const vttTime = (ms: number) => {
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${two(h)}:${two(m)}:${two(s)}.${String(ms % 1000).padStart(3, "0")}`;
};

export function toVtt(lines: Line[]): string {
  // "-->" inside the text would end the time line early, so it's made harmless.
  const cues = lines.map(
    (l) => `${vttTime(l.startMs)} --> ${vttTime(Math.max(l.endMs, l.startMs + 500))}\n${l.text.replaceAll("-->", "→")}`,
  );
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}
