import { defineConfig } from "vitest/config";
import { sharedTest, sourceResolve } from "../../packages/shared/test/setup/env.js";

export default defineConfig({
  ...sourceResolve,
  test: { include: ["test/**/*.test.ts"], ...sharedTest, testTimeout: 60_000 },
});
