/**
 * setup-storage.ts: make sure the storage bucket exists.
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
import { CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { config } from "../config.js";
import { s3, closeClients } from "../clients.js";
import { logger } from "../logger.js";

const bucket = config.s3.bucket;

try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  logger.info({ bucket }, "bucket already exists, nothing to do");
} catch (err) {
  if (err instanceof Error && err.name === "NotFound") {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    logger.info({ bucket }, "bucket created");
  } else {
    logger.error({ err }, "could not check bucket");
    process.exitCode = 1;
  }
} finally {
  await closeClients();
}
