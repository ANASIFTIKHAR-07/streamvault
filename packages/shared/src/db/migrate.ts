/**
 * migrate.ts: apply every migration in ./drizzle that this database hasn't seen yet.
 *
 *   npm run db:migrate
 *
 * Drizzle records applied migrations in a table (drizzle.__drizzle_migrations),
 * so running this again only applies NEW files. Safe to repeat (idempotent).
 *
 * Golden rule: never edit a migration file after it has been applied anywhere.
 * To change the schema, edit schema.ts and generate a NEW migration.
 */
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "./index.js";
import { closeClients } from "../clients.js";
import { baseConfig } from "../config.js";
import { logger } from "../logger.js";
import { maintainPartitions } from "../modules/playback/partitions.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

try {
  await migrate(db, { migrationsFolder });
  await maintainPartitions(); // without a table for this month, no event can be saved
  logger.info({ database: baseConfig.postgres.database }, "migrations applied");
} catch (err) {
  logger.error({ err }, "migration failed");
  process.exitCode = 1;
} finally {
  await closeClients();
}
