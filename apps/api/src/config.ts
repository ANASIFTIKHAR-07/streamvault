/**
 * config.ts: load and validate environment variables ONCE, at startup.
 *
 * Concept: FAIL FAST.
 * If a required setting is missing or wrong (e.g. API_PORT=abc), the app should
 * crash immediately with a clear message, not start "fine" and then fail
 * mysteriously 10 minutes later on the first request that needs that value.
 *
 * Concept: VALIDATE AT THE BOUNDARY.
 * process.env is untyped text from outside the program. We check it here, once,
 * and the rest of the code receives a typed, trusted `config` object.
 */
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000), // "3000" (text) → 3000 (number)
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

  POSTGRES_HOST: z.string().min(1),
  POSTGRES_PORT: z.coerce.number().int(),
  POSTGRES_USER: z.string().min(1),
  POSTGRES_PASSWORD: z.string().min(1),
  POSTGRES_DB: z.string().min(1),

  REDIS_HOST: z.string().min(1),
  REDIS_PORT: z.coerce.number().int(),

  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  // The address BROWSERS use to reach storage. Inside Docker the API talks to
  // http://storage:9000, a name that means nothing on the user's machine.
  S3_PUBLIC_ENDPOINT: z.url(),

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

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  // Print WHICH variables are wrong, but never their values (they may be secrets).
  console.error("❌ Invalid environment configuration:\n" + z.prettifyError(parsed.error));
  process.exit(1);
}

const env = parsed.data;

/** Typed, validated, grouped settings. Import this instead of reading process.env. */
export const config = {
  env: env.NODE_ENV,
  api: { port: env.API_PORT, logLevel: env.LOG_LEVEL },
  postgres: {
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD,
    database: env.POSTGRES_DB,
  },
  redis: { host: env.REDIS_HOST, port: env.REDIS_PORT },
  s3: {
    endpoint: env.S3_ENDPOINT,
    publicEndpoint: env.S3_PUBLIC_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  },
  uploads: {
    maxBytes: env.UPLOAD_MAX_BYTES,
    partBytes: env.UPLOAD_PART_BYTES,
    expiryMs: env.UPLOAD_EXPIRY_HOURS * 3_600_000,
    urlTtlSeconds: env.UPLOAD_URL_TTL_SECONDS,
    cleanupIntervalMs: env.UPLOAD_CLEANUP_INTERVAL_MINUTES * 60_000,
  },
} as const;
