/**
 * keys.ts: the keys that decrypt video segments, one per minute of video.
 *
 * ENVELOPE ENCRYPTION: the video is locked with small keys; the small keys are locked
 * with one master key from the environment. A stolen database has only locked keys, and
 * a stolen master key has nothing to open.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, asc, eq, lt } from "drizzle-orm";
import { baseConfig } from "../config.js";
import { db } from "../db/index.js";
import { videoKeys } from "../db/schema.js";

const KEY_BYTES = 16; // HLS uses AES-128
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Tied to its row: a key copied to another video or number doesn't open there. */
const label = (videoId: string, keyNumber: number) => Buffer.from(`${videoId}:${keyNumber}`);

function lock(key: Buffer, videoId: string, keyNumber: number): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", baseConfig.keyEncryptionKey, iv);
  cipher.setAAD(label(videoId, keyNumber));
  const body = Buffer.concat([cipher.update(key), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unlock(locked: Buffer, videoId: string, keyNumber: number): Buffer {
  const iv = locked.subarray(0, IV_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", baseConfig.keyEncryptionKey, iv);
  decipher.setAAD(label(videoId, keyNumber));
  decipher.setAuthTag(locked.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(locked.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

/**
 * The first `count` keys, created if needed. Four workers may ask at the same moment
 * for one video: the first insert wins, and then everyone READS the same keys.
 */
export async function ensureKeys(videoId: string, count: number): Promise<Buffer[]> {
  const rows = Array.from({ length: count }, (_, keyNumber) => ({
    videoId,
    keyNumber,
    encryptedKey: lock(randomBytes(KEY_BYTES), videoId, keyNumber),
  }));
  await db.insert(videoKeys).values(rows).onConflictDoNothing();
  const saved = await db
    .select()
    .from(videoKeys)
    .where(and(eq(videoKeys.videoId, videoId), lt(videoKeys.keyNumber, count)))
    .orderBy(asc(videoKeys.keyNumber));
  return saved.map((k) => unlock(k.encryptedKey, videoId, k.keyNumber));
}

export async function getKey(videoId: string, keyNumber: number): Promise<Buffer | undefined> {
  const [row] = await db
    .select()
    .from(videoKeys)
    .where(and(eq(videoKeys.videoId, videoId), eq(videoKeys.keyNumber, keyNumber)));
  return row && unlock(row.encryptedKey, videoId, keyNumber);
}
