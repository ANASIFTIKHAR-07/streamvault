/**
 * Settings for every test run. Tests use a SEPARATE database (svi_test), bucket and
 * queue names, so they can create and wipe data without touching development data.
 * Imported by each vitest.config.ts, which runs in the main process; workers inherit it.
 */
import { fileURLToPath } from "node:url";

process.loadEnvFile(fileURLToPath(new URL("../../../../.env", import.meta.url)));
Object.assign(process.env, {
  NODE_ENV: "test",
  POSTGRES_DB: "svi_test",
  S3_BUCKET: "streamvault-test",
  QUEUE_PREFIX: "svi-test",
  LOG_LEVEL: "fatal", // tests cause errors on purpose
});
// These tests talk to storage directly; tests/proxy checks the way through nginx.
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;

export const sharedTest = {
  globalSetup: [fileURLToPath(new URL("./global-setup.ts", import.meta.url))],
  // Test files share one database, so run files one at a time.
  fileParallelism: false,
  testTimeout: 15_000,
};
/** Use the TypeScript source of @streamvault/shared (see its package.json "exports"). */
export const sourceResolve = {
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
};
