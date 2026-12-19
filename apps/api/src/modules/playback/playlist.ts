/**
 * playlist.ts: the master playlist, "which qualities exist". Pure text, no I/O.
 *
 * Built from Postgres for every request instead of being stored as a file. So it's
 * always up to date when 1080p arrives later, and four workers never fight over it.
 */
import { hlsOutputFolder, type Rendition } from "@streamvault/shared";

export function masterPlaylist(videoId: string, ready: Rendition[], mediaBaseUrl: string): string {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS"];
  for (const r of ready) {
    const attributes = [
      `BANDWIDTH=${r.peakBps}`,
      `AVERAGE-BANDWIDTH=${r.averageBps}`,
      `RESOLUTION=${r.width}x${r.height}`,
      `CODECS="${r.codecs}"`,
      `NAME="${r.quality}"`, // for the quality menu: a 1920x800 film is "1080p", not "800p"
    ];
    lines.push(`#EXT-X-STREAM-INF:${attributes.join(",")}`);
    lines.push(`${mediaBaseUrl}/${hlsOutputFolder(videoId, r.quality, r.outputId!)}index.m3u8`);
  }
  return lines.join("\n") + "\n";
}
