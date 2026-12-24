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

export type Account = { id: string; email: string; guest: boolean };

/** How long a demo visitor's account lives. */
export const GUEST_HOURS = 24;
/** `id` names this signed-in browser: our definition of a device. */
export type Login = { id: string; user: Account };

const normalize = (email: string) => email.trim().toLowerCase();
// 256 random bits can't be guessed, so a fast hash is enough here (unlike for passwords).
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function signUp(email: string, password: string): Promise<Account | "email_taken"> {
  const user = await repo.insertUser(normalize(email), await hashPassword(password));
  return user ? toAccount(user) : "email_taken";
}

// Compared against when the email is unknown. Otherwise "wrong email" would answer
// faster than "wrong password", and reveal who has an account.
const nobody = hashPassword(randomBytes(16).toString("hex"));

export async function checkPassword(email: string, password: string): Promise<Account | undefined> {
  const user = await repo.findUserByEmail(normalize(email));
  const correct = await verifyPassword(password, user?.passwordHash ?? (await nobody));
  // A guest's password is random and never shown, so this can't match; checked anyway.
  return user && correct && !user.isGuest ? toAccount(user) : undefined;
}

const toAccount = (u: { id: string; email: string; isGuest: boolean }): Account => ({
  id: u.id,
  email: u.email,
  guest: u.isGuest,
});

/**
 * "Try the demo": a real account, made on the spot, that ends after GUEST_HOURS.
 * The address is `guest-<8 hex>@guest.invalid` (".invalid" can never be a real domain).
 */
export async function createGuest(): Promise<Account> {
  const email = `guest-${randomBytes(4).toString("hex")}@guest.invalid`;
  const user = await repo.insertGuest(email, await hashPassword(randomBytes(24).toString("hex")), GUEST_HOURS);
  return toAccount(user);
}

export const deleteExpiredGuests = () => repo.deleteExpiredGuests();

/** Returns the secret for the cookie. This is the only moment we know it. */
export async function startLogin(userId: string, days = LOGIN_DAYS): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await repo.insertLogin(userId, hashToken(token), days);
  return token;
}

export async function findLogin(token: string): Promise<Login | undefined> {
  const login = await repo.findLogin(hashToken(token));
  if (!login) return undefined;
  // Sliding expiry, but written at most once a day instead of on every request.
  const daysLeft = (login.expiresAt.getTime() - Date.now()) / 86_400_000;
  if (!login.user.guest && daysLeft < LOGIN_DAYS - 1) await repo.extendLogin(login.id, LOGIN_DAYS);
  return { id: login.id, user: login.user };
}

export const endLogin = (token: string) => repo.deleteLogin(hashToken(token));
export const deleteExpiredLogins = () => repo.deleteExpiredLogins();

/** For inviting viewers. Guests can't be found: a demo visitor sees demo videos only. */
export async function findAccountByEmail(email: string): Promise<Account | undefined> {
  const user = await repo.findUserByEmail(normalize(email));
  const account = user && toAccount(user);
  return account?.guest ? undefined : account;
}

export async function listAccounts(ids: string[]): Promise<Account[]> {
  return (await repo.findUsersByIds(ids)).map(toAccount);
}
