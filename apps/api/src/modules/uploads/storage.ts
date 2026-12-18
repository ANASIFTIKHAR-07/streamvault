/**
 * storage.ts: every S3 call the uploads module makes. No business rules.
 *
 * "It doesn't exist" is a normal answer here (after a join the upload ID is gone),
 * so those cases return undefined. Anything else (network, permissions) throws.
 */
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3, s3Presigner } from "../../clients.js";
import { config } from "../../config.js";
import type { StoredPart } from "./parts.js";

const Bucket = config.s3.bucket;

/** Calculated from the id, never stored (data-model.md, section 1). */
export const originalKey = (videoId: string) => `videos/${videoId}/original`;

const isNamed = (err: unknown, ...names: string[]) =>
  err instanceof Error && names.includes(err.name);

export async function startMultipart(videoId: string, contentType: string): Promise<string> {
  const { UploadId } = await s3.send(
    new CreateMultipartUploadCommand({
      Bucket,
      Key: originalKey(videoId),
      ContentType: contentType,
    }),
  );
  if (!UploadId) throw new Error("storage returned no upload id");
  return UploadId;
}

/**
 * A temporary permission to upload ONE part of EXACTLY `sizeBytes`.
 * content-length is part of the signature, so storage refuses any other size.
 * Signing is local arithmetic: no network call.
 */
export function signPartUrl(
  videoId: string,
  uploadId: string,
  partNumber: number,
  sizeBytes: number,
): Promise<string> {
  return getSignedUrl(
    s3Presigner,
    new UploadPartCommand({
      Bucket,
      Key: originalKey(videoId),
      UploadId: uploadId,
      PartNumber: partNumber,
      ContentLength: sizeBytes,
    }),
    {
      expiresIn: config.uploads.urlTtlSeconds,
      signableHeaders: new Set(["host", "content-length"]),
    },
  );
}

/** Parts that really arrived, or undefined if storage no longer knows this upload. */
export async function listParts(
  videoId: string,
  uploadId: string,
): Promise<StoredPart[] | undefined> {
  const parts: StoredPart[] = [];
  let marker: string | undefined;
  try {
    do {
      // At most 1,000 parts per answer, so big files need several pages.
      const page = await s3.send(
        new ListPartsCommand({
          Bucket,
          Key: originalKey(videoId),
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
      );
      for (const p of page.Parts ?? []) {
        parts.push({ partNumber: p.PartNumber!, sizeBytes: p.Size!, etag: p.ETag! });
      }
      marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
    } while (marker);
  } catch (err) {
    if (isNamed(err, "NoSuchUpload")) return undefined;
    throw err;
  }
  return parts;
}

/** Join the parts into one file. False if the upload no longer exists (already joined?). */
export async function joinParts(
  videoId: string,
  uploadId: string,
  parts: StoredPart[],
): Promise<boolean> {
  try {
    await s3.send(
      new CompleteMultipartUploadCommand({
        Bucket,
        Key: originalKey(videoId),
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
    );
    return true;
  } catch (err) {
    if (isNamed(err, "NoSuchUpload")) return false;
    throw err;
  }
}

/** Size of the joined file, or undefined if there isn't one. */
export async function originalSize(videoId: string): Promise<number | undefined> {
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket, Key: originalKey(videoId) }));
    return head.ContentLength;
  } catch (err) {
    if (isNamed(err, "NotFound", "NoSuchKey")) return undefined;
    throw err;
  }
}

/**
 * Remove everything stored for this upload. Safe to repeat.
 * We ask storage for unfinished uploads at this key instead of trusting our saved
 * upload id: if we crashed before saving it, storage still knows it.
 */
export async function purgeUpload(videoId: string): Promise<void> {
  const Key = originalKey(videoId);
  const { Uploads } = await s3.send(new ListMultipartUploadsCommand({ Bucket, Prefix: Key }));
  for (const upload of Uploads ?? []) {
    if (upload.Key !== Key) continue;
    try {
      await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId: upload.UploadId }));
    } catch (err) {
      if (!isNamed(err, "NoSuchUpload")) throw err; // already gone is what we wanted
    }
  }
  await s3.send(new DeleteObjectCommand({ Bucket, Key }));
}
