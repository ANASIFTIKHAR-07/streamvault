/**
 * setup-storage.ts: prepare the storage bucket.
 *
 *   npm run setup:storage
 *
 * Concept: IDEMPOTENT SETUP.
 * Safe to run any number of times: the first run creates things, later runs confirm
 * them. Same idea as our workers: doing something twice must not break anything.
 */
import { closeClients, logger } from "@streamvault/shared";
import { prepareBucket } from "./prepare-bucket.js";

try {
  await prepareBucket();
} catch (err) {
  logger.error({ err }, "storage setup failed");
  process.exitCode = 1;
} finally {
  await closeClients();
}
