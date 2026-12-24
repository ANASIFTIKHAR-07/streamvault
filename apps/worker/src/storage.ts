/** storage.ts: the S3 calls the worker makes. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { originalKey, s3 } from "@streamvault/shared";
import { config } from "./config.js";

const Bucket = config.s3.bucket;
const PARALLEL_UPLOADS = 8;

/** FFmpeg can't sign requests itself, so it gets a URL that works for one day. */
export function originalUrl(videoId: string): Promise<string> {
  return getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: originalKey(videoId) }), {
    expiresIn: 24 * 3600,
  });
}

/**
 * Upload one finished quality into its own folder. The playlist goes LAST: whoever can
 * see it can be sure that every segment it mentions is there.
 */
export async function uploadHls(
  dir: string,
  segments: string[],
  folder: string,
  signal: AbortSignal,
): Promise<void> {
  const put = async (name: string, ContentType: string) => {
    signal.throwIfAborted();
    await s3.send(
      new PutObjectCommand({
        Bucket,
        Key: folder + name,
        Body: await readFile(join(dir, name)), // a few MB at most
        ContentType,
        // A new attempt gets a new folder, so this file can never change.
        CacheControl: "public, max-age=31536000, immutable",
      }),
      { abortSignal: signal },
    );
  };
  const queue = [...segments];
  const lane = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) await put(name, "video/mp2t");
  };
  await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, lane));
  await put("index.m3u8", "application/vnd.apple.mpegurl");
}

/** Delete everything below `folder`, except what is below `keep`. */
export async function deleteFolder(folder: string, keep?: string): Promise<void> {
  let ContinuationToken: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket, Prefix: folder, ContinuationToken }),
    );
    const Objects = (page.Contents ?? [])
      .filter(({ Key }) => !keep || !Key!.startsWith(keep))
      .map(({ Key }) => ({ Key }));
    if (Objects.length > 0) {
      const { Errors = [] } = await s3.send(
        new DeleteObjectsCommand({ Bucket, Delete: { Objects, Quiet: true } }),
      );
      if (Errors.length > 0) throw new Error(`could not delete ${Errors.length} files`);
    }
    ContinuationToken = page.NextContinuationToken;
  } while (ContinuationToken);
}

/** Small JSON files (Module 6: the words of each piece of audio). Undefined if missing. */
export async function readJson<T>(Key: string): Promise<T | undefined> {
  try {
    const file = await s3.send(new GetObjectCommand({ Bucket, Key }));
    return JSON.parse(await file.Body!.transformToString()) as T;
  } catch (err) {
    if ((err as { name?: string }).name === "NoSuchKey") return undefined;
    throw err;
  }
}

export async function writeJson(Key: string, value: unknown): Promise<void> {
  await s3.send(
    new PutObjectCommand({ Bucket, Key, Body: JSON.stringify(value), ContentType: "application/json" }),
  );
}

export async function uploadFile(Key: string, Body: Buffer, ContentType: string): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType }));
}
