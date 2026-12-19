/** SignInPage.tsx: sign in, or make an account. */
import { useState, type FormEvent } from "react";
import { PermanentError } from "../http.js";
import { signIn, signUp, type Account } from "./api.js";

const PROBLEMS: Record<string, string> = {
  wrong_login: "That email and password don't match an account.",
  email_taken: "This email already has an account. Sign in instead.",
  invalid_email: "That doesn't look like an email address.",
  weak_password: "Use at least 10 characters. A few words work well.",
};

export function SignInPage({ onSignedIn }: { onSignedIn: (account: Account) => void }) {
  const [isNew, setIsNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = { email: String(form.get("email")), password: String(form.get("password")) };
    setBusy(true);
    setProblem(undefined);
    try {
      onSignedIn(await (isNew ? signUp(body) : signIn(body)));
    } catch (err) {
      const known = err instanceof PermanentError ? PROBLEMS[err.code] : undefined;
      const waiting = err instanceof Error && err.message === "API 429";
      setProblem(
        known ??
          (waiting
            ? "Too many tries. Wait 15 minutes, then try again."
            : "The server can't be reached. Try again in a moment."),
      );
      setBusy(false);
    }
  }

  return (
    <main className="sign-in">
      <header>
        <p className="brand">StreamVault</p>
        <h1>{isNew ? "Create an account" : "Sign in"}</h1>
      </header>
      <form onSubmit={submit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" maxLength={254} required autoFocus />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={isNew ? "new-password" : "current-password"}
            minLength={isNew ? 10 : undefined}
            maxLength={200}
            required
          />
        </label>
        {isNew && <p className="quiet">At least 10 characters. A few words work well.</p>}
        {problem && <p className="problem" role="alert">{problem}</p>}
        <div className="actions">
          <button className="primary" disabled={busy}>{isNew ? "Create account" : "Sign in"}</button>
          <button type="button" onClick={() => (setIsNew(!isNew), setProblem(undefined))}>
            {isNew ? "I already have an account" : "Create an account"}
          </button>
        </div>
      </form>
    </main>
  );
}
