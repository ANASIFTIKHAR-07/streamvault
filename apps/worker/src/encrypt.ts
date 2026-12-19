/**
 * encrypt.ts: lock the segments before they leave this machine.
 *
 * HLS "AES-128": every player can open it, if it gets the key. The files may then lie on
 * any CDN in the open; only our API hands out keys.
 *
 * We do this ourselves instead of letting FFmpeg do it, because we want a NEW KEY EVERY
 * MINUTE, changed at exactly the same segment in every quality.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 10 segments of 6 seconds: after losing access, a viewer has at most this much left. */
export const SEGMENTS_PER_KEY = 10;

export const keysNeeded = (segments: number) => Math.ceil(segments / SEGMENTS_PER_KEY);

/** Replaces the files in `dir` with encrypted ones and writes the keys' places into the playlist. */
export async function encryptHls(dir: string, segments: string[], keys: Buffer[]): Promise<void> {
  // Every segment gets its own random IV. With the same key AND the same IV, two segments
  // that begin alike would also look alike when encrypted.
  const ivs = segments.map(() => randomBytes(16));
  for (const [i, name] of segments.entries()) {
    const key = keys[Math.floor(i / SEGMENTS_PER_KEY)];
    if (!key) throw new Error(`no key for segment ${i}`);
    const cipher = createCipheriv("aes-128-cbc", key, ivs[i]!);
    const path = join(dir, name);
    await writeFile(path, Buffer.concat([cipher.update(await readFile(path)), cipher.final()]));
  }
  const playlist = join(dir, "index.m3u8");
  await writeFile(playlist, addKeys(await readFile(playlist, "utf8"), ivs));
}

/** An address relative to the playlist, so this file doesn't need to know our domain. */
export function addKeys(playlist: string, ivs: Buffer[]): string {
  let i = 0;
  return playlist.replace(/^#EXTINF:/gm, () => {
    const uri = `../keys/${Math.floor(i / SEGMENTS_PER_KEY)}`;
    return `#EXT-X-KEY:METHOD=AES-128,URI="${uri}",IV=0x${ivs[i++]!.toString("hex")}\n#EXTINF:`;
  });
}
