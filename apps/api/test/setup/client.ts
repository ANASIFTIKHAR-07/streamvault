/** A pretend browser: it's signed in, and keeps cookies like a real one. */
import { once } from "node:events";
import { auth, redis } from "@streamvault/shared";
import type { InjectOptions } from "fastify";
import { config } from "../../src/config.js";
import type { buildApp } from "../../src/app.js";
import { testUser } from "../../../../packages/shared/test/setup/owner.js";

type App = Awaited<ReturnType<typeof buildApp>>;
export type Client = Awaited<ReturnType<typeof signedIn>>;

/** Rate limits from earlier tests must not count in the next one. */
export async function forgetLimits(): Promise<void> {
  if (redis.status !== "ready") await once(redis, "ready");
  const names = await redis.keys(`${config.redisPrefix}:limit:*`);
  if (names.length > 0) await redis.del(...names);
}

export async function signedIn(app: App, email = "owner@test.local") {
  const userId = await testUser(email);
  const cookies: Record<string, string> = { sv_login: await auth.startLogin(userId) };
  return { userId, ...browser(app, cookies) };
}

export function browser(app: App, cookies: Record<string, string> = {}) {
  const inject = async (request: string | InjectOptions) => {
    const options = typeof request === "string" ? { url: request } : request;
    const res = await app.inject({ ...options, cookies: { ...cookies, ...options.cookies } });
    for (const { name, value } of res.cookies) {
      if (value) cookies[name] = value;
      else delete cookies[name];
    }
    return res;
  };
  const post = (url: string, payload: object = {}) => inject({ method: "POST", url, payload });
  return { cookies, inject, post };
}
