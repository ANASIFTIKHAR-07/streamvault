import { defineConfig } from "vitest/config";
import { sharedTest, sourceResolve } from "../../packages/shared/test/setup/env.js";

process.env.UPLOAD_PART_BYTES = String(5 * 1024 ** 2); // smallest allowed, so test files stay small
process.env.UPLOAD_MAX_BYTES = String(10 * 1024 ** 3);

export default defineConfig({
  ...sourceResolve,
  test: { include: ["test/**/*.test.ts"], ...sharedTest },
});
