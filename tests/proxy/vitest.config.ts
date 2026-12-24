/**
 * The proxy suite: runs against a RUNNING stack, through nginx, like a browser would.
 *
 *   npm run test:proxy                       laptop (wsl docker compose up -d first)
 *   PROXY_DOCKER_TESTS=1 npm run test:proxy  also stops containers on purpose (failover)
 *   PROXY_APP_URL=https://… PROXY_STORAGE_URL=https://s3.… npm run test:proxy   the server
 *
 * It creates real data in that stack: a test account with two small uploads.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

process.loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));

export default defineConfig({
  test: {
    include: ["tests/proxy/**/*.test.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 60_000,
    hookTimeout: 300_000, // waiting for the worker to process the test video
  },
});
