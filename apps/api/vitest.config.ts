/**
 * Vitest config.
 *
 * Tests run against a SEPARATE database (svi_test) so they can create and wipe
 * data freely without touching your development data in `svi`.
 * Same for storage: a separate bucket.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Load the same .env as the app, then point Postgres at the test database.
// (These run in the main Vitest process; test workers inherit them.)
process.loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
process.env.NODE_ENV = "test";
process.env.POSTGRES_DB = "svi_test";
process.env.LOG_LEVEL = "error"; // tests cause warnings on purpose
process.env.S3_BUCKET = "streamvault-test";
process.env.UPLOAD_PART_BYTES = String(5 * 1024 ** 2); // smallest allowed, so test files stay small
process.env.UPLOAD_MAX_BYTES = String(10 * 1024 ** 3);

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    // Integration test files share one database, so run files one at a time.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
