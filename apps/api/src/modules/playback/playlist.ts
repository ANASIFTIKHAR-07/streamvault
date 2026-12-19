/**
 * playlist.ts: the two kinds of playlists, as text. Pure functions, no I/O.
 *
 * Addresses INSIDE our API are relative ("480p/index.m3u8"), so the browser sends its
 * cookies along and we don't need to know our own domain. Segments are absolute: they
 * come from storage or a CDN.
 */
import { hlsOutputFolder, type Rendition } from "@streamvault/shared";

/** Which qualities exist? Built from Postgres, so it's always up to date. */
export function masterPlaylist(ready: Rendition[]): string {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS"];
  for (const r of ready) {
    const attributes = [
      `BANDWIDTH=${r.peakBps}`,
      `AVERAGE-BANDWIDTH=${r.averageBps}`,
      `RESOLUTION=${r.width}x${r.height}`,
      `CODECS="${r.codecs}"`,
      `NAME="${r.quality}"`, // for the quality menu: a 1920x800 film is "1080p", not "800p"
    ];
    lines.push(`#EXT-X-STREAM-INF:${attributes.join(",")}`, `${r.quality}/index.m3u8`);
  }
  return lines.join("\n") + "\n";
}

/** The worker's playlist, with the full address in front of every segment. */
export function mediaPlaylist(stored: string, rendition: Rendition, mediaBaseUrl: string): string {
  const { videoId, quality, outputId } = rendition;
  const folder = `${mediaBaseUrl}/${hlsOutputFolder(videoId, quality, outputId!)}`;
  return stored.replace(/^seg_/gm, `${folder}seg_`);
}
