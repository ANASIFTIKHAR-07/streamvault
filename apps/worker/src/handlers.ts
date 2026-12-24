/**
 * handlers.ts: what a worker does with one job.
 *
 * Failures are recorded in Postgres, not thrown: Postgres decides about retries. If an
 * exception does escape (the database is down), the job simply disappears from the
 * queue, and the recovery loop asks for it again later.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { hlsFolder, hlsOutputFolder, keys, logger, processing, thumbnailKey } from "@streamvault/shared";
import { config } from "./config.js";
import { encryptHls, keysNeeded } from "./encrypt.js";
import { MediaError, makeThumbnail, probe, transcode } from "./media.js";
import { deleteFolder, originalUrl, uploadFile, uploadHls } from "./storage.js";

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
    await saveThumbnail(videoId, info.durationMs, shutdown);
  } catch (err) {
    if (shutdown.aborted) return; // the recovery loop of another worker asks again
    const failure = toFailure(err);
    const outcome = await processing.failPrepare(video, failure, config.retry);
    log.warn({ ...failure, outcome }, "file check failed");
  }
}

/**
 * Nice to have, never a reason to fail: a video without a thumbnail still plays, and the
 * page shows a plain card instead.
 */
export async function saveThumbnail(videoId: string, durationMs: number | null, signal: AbortSignal): Promise<boolean> {
  const file = join(config.tempDir, `thumb-${videoId}.jpg`);
  try {
    await mkdir(config.tempDir, { recursive: true });
    await makeThumbnail({ input: await originalUrl(videoId), durationMs, output: file, signal });
    await uploadFile(thumbnailKey(videoId), await readFile(file), "image/jpeg");
    return true;
  } catch (err) {
    if (!signal.aborted) logger.warn({ err, videoId }, "thumbnail not made");
    return false;
  } finally {
    await rm(file, { force: true });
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

  // The claim id gives every attempt its own folder, on this disk and in storage.
  const dir = join(config.tempDir, claimId);
  const folder = hlsOutputFolder(video.id, quality, claimId);
  try {
    await mkdir(dir, { recursive: true });
    const { output, files } = await transcode({
      input: await originalUrl(video.id),
      outputDir: dir,
      width: rendition.width,
      height: rendition.height,
      bitrateKbps: rendition.bitrateKbps,
      durationMs: video.durationMs,
      threads: config.ffmpegThreads,
      signal,
      onProgress: (percent) => (progress = percent),
    });
    await encryptHls(dir, files, await keys.ensureKeys(video.id, keysNeeded(files.length)));
    await beat(); // still ours? Ask before touching storage
    await uploadHls(dir, files, folder, signal);

    const saved = await processing.completeRendition(claim, output);
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    if (saved) log.info({ seconds, segments: files.length, ...output }, "transcode finished");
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
    const tidy = [
      rm(dir, { recursive: true, force: true }),
      deleteUnused(claim, folder, hlsFolder(video.id, quality)),
    ];
    for (const result of await Promise.allSettled(tidy)) {
      if (result.status === "rejected") log.warn({ err: result.reason }, "could not tidy up");
    }
  }
}

/**
 * Postgres says which folder counts. If it's ours, remove what earlier attempts left
 * behind; if not, remove ours. We ASK instead of remembering: when the connection drops
 * during "save", we can't know whether it was saved, and deleting would be fatal.
 */
async function deleteUnused(
  { rendition, claimId }: processing.Claim,
  ours: string,
  all: string,
): Promise<void> {
  const current = await processing.currentOutput(rendition.id);
  if (current === claimId) await deleteFolder(all, ours);
  else await deleteFolder(ours);
}
