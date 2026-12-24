/**
 * rate-limit.ts: how often may someone do something?
 *
 * The counters are in Redis, so the limit holds for all API copies together. Losing them
 * is harmless: everyone just starts again at zero.
 *
 * FIXED WINDOW: count per minute, then start over. Simple, with a known weakness: around
 * the moment it starts over, someone can do up to twice the limit.
 */
import { logger, redis } from "@streamvault/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";

export const LIMITS = {
  login: { max: 10, seconds: 15 * 60 }, // guesses for one account from one address
  loginAddress: { max: 60, seconds: 15 * 60 }, // all accounts together
  signup: { max: 20, seconds: 3600 },
  invite: { max: 30, seconds: 3600 }, // "does this email have an account?"
  play: { max: 30, seconds: 60 },
  // Watching needs 1 key per minute, jumping around a few more. Someone who wants all
  // 120 keys of a film at once is stopped.
  key: { max: 40, seconds: 60 },
  // Module 6: each of these asks a paid AI service
  search: { max: 60, seconds: 60 },
  ask: { max: 30, seconds: 3600 },
  askGuest: { max: 10, seconds: 3600 }, // demo visitors get a smaller share
  report: { max: 10, seconds: 3600 },
  // The whole site, per day: even a flood of new guests can't empty the AI credit.
  askAll: { max: 500, seconds: 86_400 },
  // "Try the demo": guest accounts made from one address
  guest: { max: 5, seconds: 3600 },
} as const;

// In one script, so a crash between the two commands can't leave a counter forever.
const COUNT = `
  local n = redis.call('INCR', KEYS[1])
  if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return { n, redis.call('TTL', KEYS[1]) }`;

/** Seconds to wait, or 0 if allowed. */
export async function hit(name: keyof typeof LIMITS, who: string): Promise<number> {
  const { max, seconds } = LIMITS[name];
  const key = `${config.redisPrefix}:limit:${name}:${who}`;
  try {
    const [count, left] = (await Promise.race([
      redis.eval(COUNT, 1, key, seconds),
      new Promise((_, reject) => setTimeout(() => reject(new Error("too slow")), 500).unref()),
    ])) as [number, number];
    return count > max ? Math.max(1, left) : 0;
  } catch (err) {
    // FAIL OPEN: without Redis we prefer no limit over nobody being able to watch.
    logger.warn({ err, name }, "rate limit not checked");
    return 0;
  }
}

/** True if it was too much; the answer has then been sent. */
export async function tooMany(
  reply: FastifyReply,
  name: keyof typeof LIMITS,
  who: string,
): Promise<boolean> {
  const retryAfter = await hit(name, who);
  if (retryAfter === 0) return false;
  reply.log.warn({ limit: name }, "rate limit reached");
  void reply.code(429).header("retry-after", retryAfter).send({ error: "too_many_requests", retryAfter });
  return true;
}

export const addressOf = (request: FastifyRequest) => request.ip;
