/**
 * service.ts: AUTHENTICATION: who is this? (What they may do is videos/access.ts.)
 *
 * Why a session in the database, and not a JWT? A JWT is valid until it expires,
 * whatever happens. Ours ends the moment we delete the row: sign-out really signs out.
 */
import { createHash, randomBytes } from "node:crypto";
import { hashPassword, verifyPassword } from "./password.js";
import * as repo from "./repository.js";

export const LOGIN_DAYS = 30; // since the last visit

export type Account = { id: string; email: string };
/** `id` names this signed-in browser: our definition of a device. */
export type Login = { id: string; user: Account };

const normalize = (email: string) => email.trim().toLowerCase();
// 256 random bits can't be guessed, so a fast hash is enough here (unlike for passwords).
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function signUp(email: string, password: string): Promise<Account | "email_taken"> {
  const user = await repo.insertUser(normalize(email), await hashPassword(password));
  return user ? { id: user.id, email: user.email } : "email_taken";
}

// Compared against when the email is unknown. Otherwise "wrong email" would answer
// faster than "wrong password", and reveal who has an account.
const nobody = hashPassword(randomBytes(16).toString("hex"));

export async function checkPassword(email: string, password: string): Promise<Account | undefined> {
  const user = await repo.findUserByEmail(normalize(email));
  const correct = await verifyPassword(password, user?.passwordHash ?? (await nobody));
  return user && correct ? { id: user.id, email: user.email } : undefined;
}

/** Returns the secret for the cookie. This is the only moment we know it. */
export async function startLogin(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await repo.insertLogin(userId, hashToken(token), LOGIN_DAYS);
  return token;
}

export async function findLogin(token: string): Promise<Login | undefined> {
  const login = await repo.findLogin(hashToken(token));
  if (!login) return undefined;
  // Sliding expiry, but written at most once a day instead of on every request.
  const daysLeft = (login.expiresAt.getTime() - Date.now()) / 86_400_000;
  if (daysLeft < LOGIN_DAYS - 1) await repo.extendLogin(login.id, LOGIN_DAYS);
  return { id: login.id, user: login.user };
}

export const endLogin = (token: string) => repo.deleteLogin(hashToken(token));
export const deleteExpiredLogins = () => repo.deleteExpiredLogins();

export async function findAccountByEmail(email: string): Promise<Account | undefined> {
  const user = await repo.findUserByEmail(normalize(email));
  return user && { id: user.id, email: user.email };
}

export async function listAccounts(ids: string[]): Promise<Account[]> {
  return (await repo.findUsersByIds(ids)).map(({ id, email }) => ({ id, email }));
}
