/** prepare-bucket.ts: create the bucket and set who may do what with it. Safe to repeat. */
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
} from "@aws-sdk/client-s3";
import { logger, s3 } from "@streamvault/shared";
import { config } from "../config.js";

const bucket = config.s3.bucket;

async function ensureBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    logger.info({ bucket }, "bucket already exists, nothing to do");
  } catch (err) {
    if (!(err instanceof Error && err.name === "NotFound")) throw err;
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    logger.info({ bucket }, "bucket created");
  }
}

/**
 * CORS: the page (localhost:5173) and storage (localhost:9000) are different
 * origins, so the browser first asks storage "may this page talk to you?".
 * We allow only our own page: PUT to upload, GET to play. CORS is NOT what protects the bucket
 * (curl ignores it); the signed URLs do that.
 */
async function allowWebPage(): Promise<void> {
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: [...config.web.origins],
            AllowedMethods: ["PUT", "GET"],
            AllowedHeaders: ["*"],
            MaxAgeSeconds: 3600,
          },
        ],
      },
    }),
  );
  logger.info({ bucket, origins: config.web.origins }, "browser access allowed");
}

/**
 * Anyone may READ the segments (*.ts), because they are encrypted: without a key from
 * our API they are noise. That's what lets any CDN deliver them.
 * Everything else stays private: the originals, and the playlists.
 */
async function allowReadingSegments(): Promise<void> {
  const Policy = JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: "*",
        Action: ["s3:GetObject"],
        Resource: [`arn:aws:s3:::${bucket}/videos/*/hls/*.ts`],
      },
    ],
  });
  await s3.send(new PutBucketPolicyCommand({ Bucket: bucket, Policy }));
}

export async function prepareBucket(): Promise<void> {
  await ensureBucket();
  await allowWebPage();
  await allowReadingSegments();
}
