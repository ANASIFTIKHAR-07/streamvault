/** SignInPage.tsx: sign in, make an account, or look around as a guest. */
import { useState, type FormEvent } from "react";
import { PermanentError } from "../http.js";
import { Brand, ThemeButton } from "../ui/Shell.js";
import { signIn, signUp, startGuest, type Account } from "./api.js";

const PROBLEMS: Record<string, string> = {
  wrong_login: "That email and password don't match an account.",
  email_taken: "This email already has an account. Sign in instead.",
  invalid_email: "That doesn't look like an email address.",
  weak_password: "Use at least 10 characters. A few words work well.",
};

export function SignInPage({ onSignedIn }: { onSignedIn: (account: Account) => void }) {
  const [isNew, setIsNew] = useState(new URLSearchParams(location.search).has("new"));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function attempt(action: () => Promise<Account>) {
    setBusy(true);
    setProblem(undefined);
    try {
      onSignedIn(await action());
    } catch (err) {
      const known = err instanceof PermanentError ? PROBLEMS[err.code] : undefined;
      const waiting = err instanceof Error && err.message === "API 429";
      setProblem(
        known ??
          (waiting ? "Too many tries from this connection. Wait a few minutes, then try again." : "The server can't be reached. Try again in a moment."),
      );
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = { email: String(form.get("email")), password: String(form.get("password")) };
    void attempt(() => (isNew ? signUp(body) : signIn(body)));
  }

  return (
    <>
      <header className="topbar">
        <Brand />
        <span className="spacer" />
        <ThemeButton />
      </header>
      <main className="sign-in">
        <h1>{isNew ? "Create an account" : "Sign in"}</h1>
        <form className="stack" onSubmit={submit}>
          <label className="field">
            Email
            <input name="email" type="email" autoComplete="email" maxLength={254} required autoFocus />
          </label>
          <label className="field">
            Password
            <input
              name="password"
              type="password"
              autoComplete={isNew ? "new-password" : "current-password"}
              minLength={isNew ? 10 : undefined}
              maxLength={200}
              required
            />
            {isNew && <span className="quiet">At least 10 characters. A few words work well.</span>}
          </label>
          {problem && <p className="problem" role="alert">{problem}</p>}
          <div className="actions">
            <button className="primary large" disabled={busy}>{isNew ? "Create account" : "Sign in"}</button>
            <button type="button" className="plain" onClick={() => (setIsNew(!isNew), setProblem(undefined))}>
              {isNew ? "I already have an account" : "Create an account"}
            </button>
          </div>
        </form>
        <p className="divider">or</p>
        <button className="large" disabled={busy} onClick={() => void attempt(startGuest)}>
          Try the demo without an account
        </button>
      </main>
    </>
  );
}
