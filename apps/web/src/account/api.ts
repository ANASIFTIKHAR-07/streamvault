/** api.ts: accounts. The login itself is a cookie we never see (see http.ts). */
import { PermanentError, call } from "../http.js";

export type Account = { id: string; email: string; guest: boolean };

/** Undefined when nobody is signed in. */
export async function whoAmI(signal: AbortSignal): Promise<Account | undefined> {
  try {
    return await call<Account>("/auth/me", { signal });
  } catch (err) {
    if (err instanceof PermanentError) return undefined;
    throw err;
  }
}

export const signIn = (body: { email: string; password: string }) =>
  call<Account>("/auth/login", { body });
export const signUp = (body: { email: string; password: string }) =>
  call<Account>("/auth/signup", { body });
/** "Try the demo": a guest account for 24 hours, signed in at once. */
export const startGuest = () => call<Account>("/auth/guest", { method: "POST", body: {} });
export const signOut = () => call("/auth/logout", { method: "POST" });

/** guest-7f3a2b1c@guest.invalid → "Guest 7f3a" */
export const displayName = (a: Account) => (a.guest ? `Guest ${a.email.slice(6, 10)}` : a.email);
