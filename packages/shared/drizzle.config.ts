/**
 * Drizzle Kit config: used by `npm run db:generate` to turn src/db/schema.ts
 * into SQL migration files in ./drizzle. Generating doesn't touch the database;
 * applying migrations is a separate step (`npm run db:migrate`).
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});
