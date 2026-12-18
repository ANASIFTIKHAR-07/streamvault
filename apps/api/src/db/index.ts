/**
 * db/index.ts: the Drizzle ORM object, built on top of the shared Postgres pool.
 *
 *   import { db } from "../db/index.js";
 *   await db.select().from(videos).where(eq(videos.id, id));
 *
 * Drizzle doesn't open its own connections: it borrows them from the same pool
 * that clients.ts created, so there is still exactly one pool per process.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { pgPool } from "../clients.js";
import * as schema from "./schema.js";

export const db = drizzle(pgPool, { schema });
export type Db = typeof db;
