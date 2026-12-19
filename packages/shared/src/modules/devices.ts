/**
 * devices.ts: one active device per account.
 *
 * The rule: the newest device wins, but only when the viewer says so. Merely opening a
 * page on the phone doesn't stop the laptop; pressing "Watch here" does. A device we
 * haven't heard from for 30 seconds (empty battery) doesn't block anyone.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { activeDevices } from "../db/schema.js";

/** The player reports every 10 seconds, so this means three missed reports. */
export const SILENT_SECONDS = 30;

type Device = { userId: string; loginId: string };

/**
 * Become (or stay) the active device. False if another one is active.
 * One statement, so two devices pressing play together can't both win.
 */
export async function claim({ userId, loginId }: Device, takeOver = false): Promise<boolean> {
  const rows = await db
    .insert(activeDevices)
    .values({ userId, loginId })
    .onConflictDoUpdate({
      target: activeDevices.userId,
      set: { loginId, lastSeenAt: sql`now()` },
      setWhere: sql`${takeOver} OR ${activeDevices.loginId} = ${loginId}
        OR ${activeDevices.lastSeenAt} < now() - ${SILENT_SECONDS} * interval '1 second'`,
    })
    .returning({ userId: activeDevices.userId });
  return rows.length > 0;
}

export async function isActive({ userId, loginId }: Device): Promise<boolean> {
  const rows = await db
    .select({ userId: activeDevices.userId })
    .from(activeDevices)
    .where(and(eq(activeDevices.userId, userId), eq(activeDevices.loginId, loginId)));
  return rows.length > 0;
}
