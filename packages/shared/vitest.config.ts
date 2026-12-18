import { defineConfig } from "vitest/config";
import { sharedTest } from "./test/setup/env.js";

export default defineConfig({ test: { include: ["test/**/*.test.ts"], ...sharedTest } });
