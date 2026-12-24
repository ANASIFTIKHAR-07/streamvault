/** Shell.tsx: the bar at the top of every signed-in page. */
import type { ReactNode } from "react";
import { displayName, signOut, type Account } from "../account/api.js";
import { Mark, Moon, Sun } from "./icons.js";
import { useTheme } from "./theme.js";

export function ThemeButton() {
  const { theme, toggle } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button className="icon-button plain" onClick={toggle} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === "dark" ? <Sun /> : <Moon />}
    </button>
  );
}

export function Brand() {
  return (
    <a className="brand" href="/">
      <Mark /> StreamVault
    </a>
  );
}

export function Shell({ account, current, children }: { account: Account; current?: "library"; children: ReactNode }) {
  return (
    <>
      <header className="topbar">
        <Brand />
        <nav aria-label="Main">
          <a href="/" aria-current={current === "library" ? "page" : undefined}>Library</a>
        </nav>
        <span className="spacer" />
        <span className="who" title={account.guest ? undefined : account.email}>{displayName(account)}</span>
        <ThemeButton />
        <button onClick={() => void signOut().finally(() => location.assign("/"))}>Sign out</button>
      </header>
      {account.guest && (
        <p className="guest-note">
          You're exploring as a guest. Your guest account and everything in it is deleted after 24 hours.
          <button onClick={() => void signOut().finally(() => location.assign("/signin?new"))}>Create an account to upload</button>
        </p>
      )}
      <main className="page">{children}</main>
    </>
  );
}
