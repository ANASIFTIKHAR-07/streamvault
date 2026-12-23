/** config.ts: the worker's own settings, added to the ones shared with the API. */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseConfig, loadEnv } from "@streamvault/shared";
import { z } from "zod";

const env = loadEnv(
  z
    .object({
      // Videos processed at once by THIS process. FFmpeg already uses several CPU
      // cores, so to go faster start more workers on more machines instead.
      WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
      FFMPEG_THREADS: z.coerce.number().int().min(0).default(0), // 0 = FFmpeg decides
      WORKER_HEARTBEAT_SECONDS: z.coerce.number().positive().default(10),
      WORKER_SILENT_SECONDS: z.coerce.number().positive().default(60),
      JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(3),
      JOB_RETRY_SECONDS: z.coerce.number().positive().default(30), // then 60, 120, ...
      JOB_REDISPATCH_SECONDS: z.coerce.number().positive().default(300),
      QUEUE_PREFIX: z.string().min(1).default("svi"),
      // Module 6: speech to text. Optional: without a key, transcripts fail with a clear
      // reason and everything else keeps working.
      DEEPGRAM_API_KEY: z.string().min(1).optional(),
      DEEPGRAM_MODEL: z.string().min(1).default("nova-3"),
    })
    // One slow heartbeat must not look like a death.
    .refine((e) => e.WORKER_SILENT_SECONDS >= e.WORKER_HEARTBEAT_SECONDS * 3, {
      path: ["WORKER_SILENT_SECONDS"],
      message: "must be at least 3 times WORKER_HEARTBEAT_SECONDS",
    }),
);

export const config = {
  ...baseConfig,
  concurrency: env.WORKER_CONCURRENCY,
  ffmpegThreads: env.FFMPEG_THREADS,
  heartbeatMs: env.WORKER_HEARTBEAT_SECONDS * 1000,
  silentSeconds: env.WORKER_SILENT_SECONDS,
  retry: { maxAttempts: env.JOB_MAX_ATTEMPTS, baseDelayMs: env.JOB_RETRY_SECONDS * 1000 },
  redispatchSeconds: env.JOB_REDISPATCH_SECONDS,
  queuePrefix: env.QUEUE_PREFIX,
  deepgram: { apiKey: env.DEEPGRAM_API_KEY, model: env.DEEPGRAM_MODEL },
  tempDir: join(tmpdir(), "streamvault"),
} as const;
