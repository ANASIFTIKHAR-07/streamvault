/**
 * health.ts: liveness and readiness endpoints.
 *
 *   GET /health/live   "Is the process running?"           (checks nothing external)
 *   GET /health/ready  "Can this instance do real work?"   (checks every dependency)
 *
 * Liveness must NOT check dependencies: if Postgres is down, restarting the API
 * doesn't fix Postgres. Readiness tells a load balancer "don't send me traffic yet".
 */
import type { FastifyInstance } from "fastify";
import { HeadBucketCommand } from "@aws-sdk/client-s3";
import { config } from "./config.js";
import { pgPool, redis, s3 } from "@streamvault/shared";

const CHECK_TIMEOUT_MS = 2_000;

type CheckResult = {
  status: "up" | "down";
  latencyMs: number;
  error?: string;
};

/**
 * Reject if `promise` doesn't settle within `ms`.
 * A dependency that HANGS is worse than one that fails: without this, the
 * health endpoint itself would hang, and the problem detector becomes the problem.
 */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer); // don't leave a timer running after the check finished
  }
}

/**
 * Run one check, measure it, and turn any failure into a result.
 * This function NEVER throws: a failed dependency is data ("down"), not a crash.
 */
async function runCheck(check: () => Promise<unknown>): Promise<CheckResult> {
  const started = performance.now();
  const latency = () => Math.round(performance.now() - started);
  try {
    await withTimeout(check(), CHECK_TIMEOUT_MS);
    return { status: "up", latencyMs: latency() };
  } catch (err) {
    return { status: "down", latencyMs: latency(), error: describeError(err) };
  }
}

function describeError(err: unknown): string {
  // "localhost" can mean both ::1 (IPv6) and 127.0.0.1 (IPv4). Node tries both and,
  // if both fail, wraps them in an AggregateError with an empty message.
  // Show the inner reasons instead, e.g. "ECONNREFUSED".
  if (err instanceof AggregateError && err.errors.length > 0) {
    const codes = err.errors.map((e: { code?: string }) => e.code ?? "unknown");
    return `connection failed: ${[...new Set(codes)].join(", ")}`;
  }
  if (err instanceof Error) {
    // AWS SDK errors carry a short code in `name` (e.g. "NotFound") and often an empty message.
    return err.message ? `${err.name}: ${err.message}` : err.name;
  }
  return String(err);
}

// ── The individual checks: each is the cheapest call that proves the dependency works ──
const checkPostgres = () => pgPool.query("SELECT 1");
const checkRedis = () => redis.ping();
const checkStorage = () => s3.send(new HeadBucketCommand({ Bucket: config.s3.bucket }));

/** Fastify plugin: registers both health routes on the app. */
export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health/live", async () => ({
    status: "ok",
    uptimeSeconds: Math.round(process.uptime()),
  }));

  app.get("/health/ready", async (_request, reply) => {
    // All three run IN PARALLEL: total time ≈ the slowest check, not the sum.
    // Promise.all is safe here because runCheck never rejects. (With checks
    // that could throw, Promise.all would abort on the first failure and hide
    // the others' results; that's when you'd need Promise.allSettled.)
    const [postgres, redisResult, storage] = await Promise.all([
      runCheck(checkPostgres),
      runCheck(checkRedis),
      runCheck(checkStorage),
    ]);

    const checks = { postgres, redis: redisResult, storage };
    const ready = Object.values(checks).every((c) => c.status === "up");

    return reply.code(ready ? 200 : 503).send({
      status: ready ? "ready" : "not_ready",
      checks,
    });
  });
}
