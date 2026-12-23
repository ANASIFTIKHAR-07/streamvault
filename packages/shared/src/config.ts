/**
 * config.ts: settings that BOTH the API and the worker need, plus the helper that
 * each app uses for its own settings.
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

/** Validate process.env, or stop the program with a readable message. */
export function loadEnv<T extends z.ZodType>(schema: T): z.output<T> {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Print WHICH variables are wrong, but never their values (they may be secrets).
    console.error("❌ Invalid environment configuration:\n" + z.prettifyError(parsed.error));
    process.exit(1);
  }
  return parsed.data;
}

const env = loadEnv(
  z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int(), // "5433" (text) → 5433 (number)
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

    // Encrypts the video keys in the database. If it's lost, every video must be
    // processed again from its original.
    KEY_ENCRYPTION_KEY: z
      .string()
      .refine((s) => Buffer.from(s, "base64").length === 32, "must be 32 random bytes in base64"),

    // Module 6. Optional: without a key, everything else works and the AI features
    // report "not configured".
    GEMINI_API_KEY: z.string().min(1).optional(),
    GEMINI_EMBEDDING_MODEL: z.string().min(1).default("gemini-embedding-2"),
    GEMINI_TEXT_MODEL: z.string().min(1).default("gemini-3.5-flash-lite"),
  }),
);

export const baseConfig = {
  env: env.NODE_ENV,
  logLevel: env.LOG_LEVEL,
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
  keyEncryptionKey: Buffer.from(env.KEY_ENCRYPTION_KEY, "base64"),
  gemini: {
    apiKey: env.GEMINI_API_KEY,
    embeddingModel: env.GEMINI_EMBEDDING_MODEL,
    textModel: env.GEMINI_TEXT_MODEL,
  },
} as const;
