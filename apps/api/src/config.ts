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
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  },
} as const;
