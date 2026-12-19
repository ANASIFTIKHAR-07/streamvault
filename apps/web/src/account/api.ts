/** api.ts: accounts. The login itself is a cookie we never see (see http.ts). */
import { PermanentError, call } from "../http.js";

export type Account = { id: string; email: string };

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
export const signOut = () => call("/auth/logout", { method: "POST" });
