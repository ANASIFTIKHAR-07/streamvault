/** storage.ts: the S3 calls the worker makes. */
import { createReadStream } from "node:fs";
import {
  AbortMultipartUploadCommand,
  GetObjectCommand,
  ListMultipartUploadsCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { originalKey, s3 } from "@streamvault/shared";
import { config } from "./config.js";

const Bucket = config.s3.bucket;

/** FFmpeg can't sign requests itself, so it gets a URL that works for one day. */
export function originalUrl(videoId: string): Promise<string> {
  return getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: originalKey(videoId) }), {
    expiresIn: 24 * 3600,
  });
}

/**
 * The file appears in storage complete or not at all, and always at the same key. So
 * doing this twice replaces the file with an equal one; it never creates a second.
 */
export async function uploadMp4(path: string, Key: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await abortUnfinished(Key);
  const upload = new Upload({
    client: s3,
    params: { Bucket, Key, Body: createReadStream(path), ContentType: "video/mp4" },
    partSize: 10 * 1024 ** 2,
    queueSize: 2,
  });
  const stop = () => void upload.abort();
  signal.addEventListener("abort", stop);
  try {
    await upload.done();
  } catch (err) {
    signal.throwIfAborted();
    throw err;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Parts left behind by a worker that crashed while uploading still cost money. */
async function abortUnfinished(Key: string): Promise<void> {
  const { Uploads } = await s3.send(new ListMultipartUploadsCommand({ Bucket, Prefix: Key }));
  for (const { Key: key, UploadId } of Uploads ?? []) {
    if (key === Key) await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }));
  }
}
