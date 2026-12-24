/**
 * config.ts: the API's own settings, added to the ones shared with the worker.
 * How validation works: packages/shared/src/config.ts.
 */
import { baseConfig, loadEnv } from "@streamvault/shared";
import { z } from "zod";

const EnvSchema = z.object({
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000), // "3000" (text) → 3000 (number)

  // The address BROWSERS use to reach storage. Inside Docker the API talks to
  // http://storage:9000, a name that means nothing on the user's machine.
  S3_PUBLIC_ENDPOINT: z.url(),
  // Where players fetch segments: storage now, a CDN in Module 7
  MEDIA_BASE_URL: z.url().optional(),
  // The web pages allowed to call the API and upload to storage (CORS). Several are
  // separated by commas, e.g. the Vite dev server and the built page behind nginx locally.
  WEB_ORIGIN: z
    .string()
    .default("http://localhost:5173")
    .transform((v) => v.split(",").map((o) => o.trim()).filter(Boolean))
    .pipe(z.array(z.url()).min(1)),
  // Which addresses may tell us the visitor's real address (X-Forwarded-For): our own
  // nginx, never the visitor. Unset = trust nobody. See docs/operations/proxy.md
  //   e.g. "172.30.0.2" (nginx's fixed address in docker-compose.yml), "uniquelocal", "10.0.0.0/8"
  TRUST_PROXY: z.string().optional(),

  // Signs playback tickets. Changing it only makes players fetch a new ticket.
  TICKET_SECRET: z.string().min(32),
  // Cookies only over HTTPS. Must be true everywhere except on http://localhost
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),
  QUEUE_PREFIX: z.string().min(1).default("svi"), // keeps test and real keys in Redis apart

  UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(10 * 1024 ** 3), // 10 GB
  // S3 rule: every part except the last must be at least 5 MB
  UPLOAD_PART_BYTES: z.coerce.number().int().min(5 * 1024 ** 2).max(5 * 1024 ** 3).default(10 * 1024 ** 2),
  UPLOAD_EXPIRY_HOURS: z.coerce.number().positive().default(24), // since the last activity
  UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(7 * 24 * 3600).default(3600),
  UPLOAD_CLEANUP_INTERVAL_MINUTES: z.coerce.number().positive().max(24 * 60).default(10),
})
  // S3 rule: at most 10,000 parts per upload
  .refine((e) => Math.ceil(e.UPLOAD_MAX_BYTES / e.UPLOAD_PART_BYTES) <= 10_000, {
    path: ["UPLOAD_PART_BYTES"],
    message: "too small: the largest allowed file would need more than 10,000 parts",
  })
  // Signing is the activity we can see. A URL that outlives the session would
  // let an upload expire while it is still running.
  .refine((e) => e.UPLOAD_URL_TTL_SECONDS < e.UPLOAD_EXPIRY_HOURS * 3600, {
    path: ["UPLOAD_URL_TTL_SECONDS"],
    message: "must be shorter than UPLOAD_EXPIRY_HOURS",
  });

const env = loadEnv(EnvSchema);

/** Typed, validated, grouped settings. Import this instead of reading process.env. */
export const config = {
  ...baseConfig,
  api: { port: env.API_PORT },
  s3: { ...baseConfig.s3, publicEndpoint: env.S3_PUBLIC_ENDPOINT },
  ticketSecret: env.TICKET_SECRET,
  cookies: { secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === "true" : baseConfig.env === "production" },
  redisPrefix: env.QUEUE_PREFIX,
  mediaBaseUrl: env.MEDIA_BASE_URL ?? `${env.S3_PUBLIC_ENDPOINT}/${baseConfig.s3.bucket}`,
  // No trailing slash: CORS compares exactly. The first is the main one.
  web: { origins: env.WEB_ORIGIN.map((o) => new URL(o).origin), origin: new URL(env.WEB_ORIGIN[0]!).origin },
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  uploads: {
    maxBytes: env.UPLOAD_MAX_BYTES,
    partBytes: env.UPLOAD_PART_BYTES,
    expiryMs: env.UPLOAD_EXPIRY_HOURS * 3_600_000,
    urlTtlSeconds: env.UPLOAD_URL_TTL_SECONDS,
    cleanupIntervalMs: env.UPLOAD_CLEANUP_INTERVAL_MINUTES * 60_000,
  },
} as const;

/** A comma-separated list of addresses or names Fastify understands; unset = trust nobody. */
function parseTrustProxy(value: string | undefined): false | string[] {
  if (!value) return false;
  return value.split(",").map((v) => v.trim()).filter(Boolean);
}
