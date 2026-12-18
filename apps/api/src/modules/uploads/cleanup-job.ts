/**
 * cleanup-job.ts: runs the upload cleanup on a timer, starting right away.
 *
 * It lives in the API process for now; Module 3 moves it to the worker. Several API
 * copies may run it at once: each session is claimed atomically in Postgres.
 */
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import { cleanupUploads } from "./service.js";

/** Returns a function that stops the timer and waits for a pass in progress. */
export function startUploadCleanup(): () => Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const pass = async (): Promise<void> => {
    try {
      const summary = await cleanupUploads();
      if (summary.expired + summary.recovered + summary.failed > 0) {
        logger.info(summary, "upload cleanup finished");
      }
    } catch (err) {
      logger.warn({ err }, "upload cleanup could not run, will retry"); // e.g. Postgres is down
    }
    if (stopped) return;
    // Schedule the next pass only after this one ends, so passes never overlap.
    timer = setTimeout(() => {
      running = pass();
    }, config.uploads.cleanupIntervalMs);
  };
  let running = pass();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
