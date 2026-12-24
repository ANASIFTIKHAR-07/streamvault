/** repository.ts: the ONLY place that reads or writes `users` and `login_sessions`. */
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { loginSessions, users, type User } from "../../db/schema.js";

/** A guest: a random address nobody can sign in with, and an end date. */
export async function insertGuest(email: string, passwordHash: string, hours: number): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({ email, passwordHash, isGuest: true, expiresAt: sql`now() + make_interval(hours => ${hours}::int)` })
    .returning();
  return user!;
}

/** Everything a guest made goes with them: logins, device, progress (ON DELETE CASCADE). */
export async function deleteExpiredGuests(): Promise<number> {
  const gone = await db
    .delete(users)
    .where(and(eq(users.isGuest, true), lte(users.expiresAt, sql`now()`)))
    .returning({ id: users.id });
  return gone.length;
}

/** Undefined if the email is taken. The UNIQUE constraint decides, so no race is possible. */
export async function insertUser(email: string, passwordHash: string): Promise<User | undefined> {
  const [user] = await db
    .insert(users)
    .values({ email, passwordHash })
    .onConflictDoNothing({ target: users.email })
    .returning();
  return user;
}

export async function findUserByEmail(email: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.email, email));
  return user;
}

export async function findUsersByIds(ids: string[]): Promise<User[]> {
  return ids.length === 0 ? [] : db.select().from(users).where(inArray(users.id, ids));
}

export async function insertLogin(userId: string, tokenHash: string, days: number): Promise<void> {
  const expiresAt = sql`now() + make_interval(days => ${days}::int)`;
  await db.insert(loginSessions).values({ userId, tokenHash, expiresAt });
}

export async function findLogin(tokenHash: string) {
  const [row] = await db
    .select({
      id: loginSessions.id,
      expiresAt: loginSessions.expiresAt,
      user: { id: users.id, email: users.email, guest: users.isGuest },
      userExpiresAt: users.expiresAt,
    })
    .from(loginSessions)
    .innerJoin(users, eq(users.id, loginSessions.userId))
    .where(
      and(
        eq(loginSessions.tokenHash, tokenHash),
        gt(loginSessions.expiresAt, sql`now()`),
        // An expired guest is signed out at once, even before the cleanup deletes them.
        or(isNull(users.expiresAt), gt(users.expiresAt, sql`now()`)),
      ),
    );
  return row;
}

export async function extendLogin(id: string, days: number): Promise<void> {
  await db
    .update(loginSessions)
    .set({ expiresAt: sql`now() + make_interval(days => ${days}::int)` })
    .where(eq(loginSessions.id, id));
}

export async function deleteLogin(tokenHash: string): Promise<void> {
  await db.delete(loginSessions).where(eq(loginSessions.tokenHash, tokenHash));
}

export async function deleteExpiredLogins(): Promise<void> {
  await db.delete(loginSessions).where(lte(loginSessions.expiresAt, sql`now()`));
}
