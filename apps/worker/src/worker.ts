/**
 * worker.ts: the worker's entry point (processing plane). Start as many as you like,
 * on as many machines as you like: they share work through Redis and Postgres only.
 */
import { closeClients, logger } from "@streamvault/shared";
import { Worker } from "bullmq";
import { config } from "./config.js";
import { handlePrepare, handleTranscode, ShutdownError } from "./handlers.js";
import { startHousekeeping, startRecovery, startRelay } from "./loops.js";
import { createQueues, type JobData } from "./queues.js";
import { handleTranscribe } from "./transcribe.js";

const shutdown = new AbortController();
const queues = createQueues();

type Handler = (id: string, shutdown: AbortSignal) => Promise<void>;

function consume(name: string, concurrency: number, handle: Handler): Worker<JobData> {
  const worker = new Worker<JobData>(name, (job) => handle(job.data.id, shutdown.signal), {
    prefix: config.queuePrefix,
    connection: config.redis,
    concurrency,
    // BullMQ hands the job of a silent worker to another one. Let it do so as often as
    // needed: our own claim decides whether there's really something to do.
    maxStalledCount: 1_000,
  });
  worker.on("error", (err) => logger.debug({ err }, `${name}: queue connection`));
  worker.on("failed", (job, err) => logger.error({ err, id: job?.data.id }, `${name}: job crashed`));
  return worker;
}

const workers = [
  // Checking is quick and light, so it never has to wait behind a long transcode.
  consume("prepare", 2, handlePrepare),
  consume("transcode", config.concurrency, handleTranscode),
  // Mostly waiting for AI services, not using the CPU, so two can run beside a transcode.
  consume("transcribe", 2, (id, signal) => handleTranscribe(id, signal)),
];
const stopLoops = [startRelay(queues), startRecovery(), startHousekeeping()];
logger.info({ concurrency: config.concurrency }, "worker started");

/** Docker sends SIGTERM and waits 10 seconds: hand back unfinished work, then leave. */
async function stop(signal: string): Promise<void> {
  if (shutdown.signal.aborted) return;
  logger.info({ signal }, "worker stopping");
  setTimeout(() => {
    logger.error("shutdown timed out, forcing exit"); // the heartbeat rule covers the rest
    process.exit(1);
  }, 8_000).unref();

  shutdown.abort(new ShutdownError(signal));
  await Promise.allSettled(workers.map((w) => w.close()));
  await Promise.allSettled(stopLoops.map((stopLoop) => stopLoop()));
  await Promise.allSettled(Object.values(queues).map((q) => q.close()));
  await closeClients();
  process.exit(0);
}
process.once("SIGINT", () => void stop("SIGINT"));
process.once("SIGTERM", () => void stop("SIGTERM"));
