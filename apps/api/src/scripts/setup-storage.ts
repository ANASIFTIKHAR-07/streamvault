/**
 * setup-storage.ts: make sure the storage bucket exists and accepts our web page.
 *
 *   npm run setup:storage
 *
 * Concept: IDEMPOTENT SETUP.
 * Safe to run any number of times: first run creates the bucket, later runs
 * see it exists and do nothing. Same idea as our workers later: running
 * something twice must not break anything.
 *
 * Why not create the bucket inside the health check? A health check must only
 * OBSERVE. If it changed things, "checking" the system would alter the system.
 */
import { CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand } from "@aws-sdk/client-s3";
import { config } from "../config.js";
import { s3, closeClients } from "@streamvault/shared";
import { logger } from "@streamvault/shared";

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
 * origins, so the browser first asks storage "may this page upload to you?".
 * We allow only our own page, and only PUT. CORS is NOT what protects the bucket
 * (curl ignores it); the signed URLs do that.
 */
async function allowWebUploads(): Promise<void> {
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: [config.web.origin],
            AllowedMethods: ["PUT"],
            AllowedHeaders: ["*"],
            MaxAgeSeconds: 3600,
          },
        ],
      },
    }),
  );
  logger.info({ bucket, origin: config.web.origin }, "browser uploads allowed");
}

try {
  await ensureBucket();
  await allowWebUploads();
} catch (err) {
  logger.error({ err }, "storage setup failed");
  process.exitCode = 1;
} finally {
  await closeClients();
}
