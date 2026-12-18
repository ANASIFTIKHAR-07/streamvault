/**
 * logger.ts: one structured logger for the API and the worker.
 *
 * Every log line is JSON ({"level":30,"msg":"...","videoId":"..."}), so later
 * (Module 7) logs can be searched and filtered like data, not just read.
 * Fastify uses this same instance, so request logs and our own logs match.
 */
import { pino } from "pino";
import { baseConfig } from "./config.js";

export const logger = pino({ level: baseConfig.logLevel });
