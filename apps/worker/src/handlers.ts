/**
 * handlers.ts: what a worker does with one job.
 *
 * Failures are recorded in Postgres, not thrown: Postgres decides about retries. If an
 * exception does escape (the database is down), the job simply disappears from the
 * queue, and the recovery loop asks for it again later.
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { logger, processing, renditionKey } from "@streamvault/shared";
import { config } from "./config.js";
import { MediaError, probe, transcode } from "./media.js";
import { originalUrl, uploadMp4 } from "./storage.js";

/** Why work on a job was stopped from outside. */
export class ShutdownError extends Error {}
class ClaimLostError extends Error {}

function toFailure(err: unknown): processing.Failure {
  if (err instanceof MediaError) return { permanent: err.permanent, message: err.message };
  return { permanent: false, message: err instanceof Error ? err.message : String(err) };
}

/** Is this really a video we can use? Then create one job per quality. */
export async function handlePrepare(videoId: string, shutdown: AbortSignal): Promise<void> {
  const video = await processing.beginPrepare(videoId);
  if (!video) return; // a duplicate message, or the video was deleted
  const log = logger.child({ videoId, attempt: video.prepareAttempts });
  try {
    // More starts than attempts allowed: earlier ones never got to report anything.
    if (video.prepareAttempts > config.retry.maxAttempts) {
      throw new MediaError("Checking this file keeps crashing the worker.", true);
    }
    const info = await probe(await originalUrl(videoId), shutdown);
    if (await processing.startProcessing(videoId, info)) log.info(info, "file checked, jobs created");
  } catch (err) {
    if (shutdown.aborted) return; // the recovery loop of another worker asks again
    const failure = toFailure(err);
    const outcome = await processing.failPrepare(video, failure, config.retry);
    log.warn({ ...failure, outcome }, "file check failed");
  }
}

/** Make one quality of one video. */
export async function handleTranscode(renditionId: string, shutdown: AbortSignal): Promise<void> {
  const claim = await processing.claimRendition(renditionId);
  if (!claim) return; // a duplicate message: someone else has it, or it's done
  const { rendition, video, claimId } = claim;
  const { quality, attempts: attempt } = rendition;
  const log = logger.child({ videoId: video.id, quality, attempt });
  log.info("transcode started");
  const started = Date.now();

  const lost = new AbortController();
  const signal = AbortSignal.any([shutdown, lost.signal]);
  let progress = 0;
  const beat = async () => {
    try {
      if (!(await processing.heartbeat(claim, progress))) lost.abort(new ClaimLostError());
    } catch (err) {
      log.warn({ err }, "heartbeat not saved"); // keep working: the database may be back soon
    }
  };
  const timer = setInterval(() => void beat(), config.heartbeatMs);

  // The claim id makes the folder unique, even when two workers share one machine.
  const dir = join(config.tempDir, claimId);
  try {
    await mkdir(dir, { recursive: true });
    const output = join(dir, `${quality}.mp4`);
    const { sizeBytes } = await transcode({
      input: await originalUrl(video.id),
      output,
      width: rendition.width,
      height: rendition.height,
      bitrateKbps: rendition.bitrateKbps,
      durationMs: video.durationMs,
      threads: config.ffmpegThreads,
      signal,
      onProgress: (percent) => (progress = percent),
    });
    await beat(); // still ours? Ask before touching storage
    await uploadMp4(output, renditionKey(video.id, quality), signal);

    const saved = await processing.completeRendition(claim, sizeBytes);
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    if (saved) log.info({ seconds, sizeBytes }, "transcode finished");
    else log.warn("finished, but another worker has taken over: result ignored");
  } catch (err) {
    if (lost.signal.aborted) {
      log.warn("another worker has taken over: stopped");
    } else if (shutdown.aborted) {
      await processing.releaseRendition(claim);
      log.info("worker is stopping: job handed back");
    } else {
      const failure = toFailure(err);
      await processing.failRendition(claim, failure, config.retry);
      log.warn(failure, "transcode failed");
    }
  } finally {
    clearInterval(timer);
    await rm(dir, { recursive: true, force: true }).catch((err: unknown) =>
      log.warn({ err }, "could not delete temporary files"),
    );
  }
}
