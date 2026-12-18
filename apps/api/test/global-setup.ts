/**
 * Runs ONCE before all tests: make sure the test database exists and is migrated.
 */
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export default async function setup(): Promise<void> {
  const database = process.env.POSTGRES_DB ?? "";

  // Safety guard: tests TRUNCATE tables. Never let them run against a real database.
  if (!database.endsWith("_test")) {
    throw new Error(`Refusing to run tests against database "${database}" (must end with _test)`);
  }

  const connection = {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
  };

  // 1. Create the test database if it doesn't exist (connect to the built-in "postgres" db to do it)
  const admin = new pg.Client({ ...connection, database: "postgres" });
  await admin.connect();
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${database}"`);
    }
  } finally {
    await admin.end();
  }

  // 2. Apply all migrations to it, exactly like production would
  const pool = new pg.Pool({ ...connection, database });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    });
  } finally {
    await pool.end();
  }
}
