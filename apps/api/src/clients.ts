/**
 * clients.ts: connections to our three dependencies, created ONCE at startup.
 *
 * Concept: CONNECTION REUSE.
 * Opening a database connection takes a network round trip, authentication
 * and memory on the server. Doing that per request is slow and can exhaust
 * the database's connection limit. So each client is created once here, and
 * every other file imports and reuses it.
 */
import pg from "pg";
import { Redis } from "ioredis";
import { S3Client } from "@aws-sdk/client-s3";
import { config } from "./config.js";
import { logger } from "./logger.js";

// ── PostgreSQL ────────────────────────────────────────────────────────────────
// A Pool keeps up to `max` open connections and lends them out per query.
// (Application code uses Drizzle's `db` from db/index.ts, which borrows from this pool.)
export const pgPool = new pg.Pool({
  ...config.postgres,
  max: 10,                        // at most 10 connections from this API instance
  connectionTimeoutMillis: 2_000, // give up if no connection within 2s (don't hang)
  idleTimeoutMillis: 30_000,      // close connections unused for 30s
});

// An idle connection can die (e.g. Postgres restarts). Without this listener,
// that error is "unhandled" and crashes the whole Node process.
pgPool.on("error", (err) => logger.warn({ err }, "postgres: idle client error"));

// ── Redis ─────────────────────────────────────────────────────────────────────
// This client is for quick commands (health checks, later caching / rate limits).
// The BullMQ queue (Module 3) will use its OWN connections with different settings.
export const redis = new Redis({
  host: config.redis.host,
  port: config.redis.port,
  // By default ioredis QUEUES commands while disconnected and waits forever for
  // the connection to return. For an API that must answer quickly, a command
  // should fail fast instead, so the caller can report "Redis is down".
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

// ioredis reconnects automatically in the background. Log each failure as a
// warning instead of crashing (an "error" event with no listener throws).
redis.on("error", (err) => logger.warn({ err: err.message }, "redis: connection error"));

// ── S3-compatible storage ─────────────────────────────────────────────────────
export const s3 = new S3Client({
  endpoint: config.s3.endpoint,
  region: config.s3.region,
  credentials: {
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
  },
  // AWS uses "virtual-hosted" URLs (streamvault.s3.amazonaws.com). Local
  // S3-compatible servers need "path-style" URLs (localhost:9000/streamvault).
  forcePathStyle: true,
});

/**
 * Used ONLY to create signed URLs for browsers (it never opens a connection).
 * The host name is part of the signature, so URLs must be signed for the address
 * the browser will really use; changing the host afterwards breaks them.
 */
export const s3Presigner = new S3Client({
  endpoint: config.s3.publicEndpoint,
  region: config.s3.region,
  credentials: {
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
  },
  forcePathStyle: true,
  // By default the SDK adds a checksum of the body. When signing there is no body
  // yet, so it would sign the checksum of NOTHING and real uploads could be rejected.
  requestChecksumCalculation: "WHEN_REQUIRED",
});

/** Close every connection cleanly. Called on shutdown. */
export async function closeClients(): Promise<void> {
  await Promise.allSettled([pgPool.end(), closeRedis()]);
  s3.destroy();
  s3Presigner.destroy();
}

/**
 * `quit()` politely sends QUIT and waits for Redis to reply, which only works on
 * a connection that is ready. If the client is still connecting (or reconnecting),
 * QUIT can't be sent (offline queue is off) and the process could hang.
 * In that case, drop the connection immediately instead.
 * (Found by testing: a short script that exited before Redis connected hung.)
 */
async function closeRedis(): Promise<void> {
  if (redis.status === "ready") {
    await redis.quit();
  } else {
    redis.disconnect(); // also stops automatic reconnect attempts
  }
}
