/**
 * Landing.tsx: what a visitor from a shared link sees first. It has one job: show in a
 * few seconds what StreamVault does, and let them try it without filling in a form.
 */
import { useState } from "react";
import { startGuest } from "../account/api.js";
import { Brand, ThemeButton } from "../ui/Shell.js";
import { HeroDemo } from "./HeroDemo.js";

const STEPS = [
  {
    title: "Upload",
    text: "Send files of many gigabytes. If the connection drops, the upload continues where it stopped.",
  },
  {
    title: "Process",
    text: "Workers make four qualities, from 240p to 1080p. A worker that crashes hands its job to another.",
  },
  {
    title: "Stream securely",
    text: "Only people you invite can watch. The video is encrypted with a new key every minute, and every viewer's name moves across the picture.",
  },
  {
    title: "Understand",
    text: "Subtitles, chapters, search inside what was said, and answers that link to the exact moment.",
  },
];

export function Landing() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function tryDemo() {
    setBusy(true);
    setProblem(undefined);
    try {
      await startGuest();
      location.assign("/");
    } catch (err) {
      setBusy(false);
      setProblem(
        err instanceof Error && err.message === "API 429"
          ? "Too many demo visits from this connection. Wait an hour, or create an account."
          : "The demo can't start right now. Try again in a moment.",
      );
    }
  }

  return (
    <>
      <header className="topbar">
        <Brand />
        <span className="spacer" />
        <ThemeButton />
        <a className="button" href="/signin">Sign in</a>
      </header>
      <main className="page">
        <section className="hero">
          <div>
            <h1>Private video, searchable to the second.</h1>
            <p className="lead">
              Share a lecture or a meeting with only the people you choose. StreamVault streams it
              encrypted, writes the subtitles, and answers questions about it with the exact moment.
            </p>
            <div className="actions">
              <button className="primary large" onClick={() => void tryDemo()} disabled={busy}>
                {busy ? "Starting the demo…" : "Try the demo"}
              </button>
              <a className="button large" href="/signin?new">Create an account</a>
            </div>
            {problem ? (
              <p className="problem fine" role="alert">{problem}</p>
            ) : (
              <p className="quiet fine">No sign-up for the demo. Your guest account is deleted after 24 hours.</p>
            )}
          </div>
          <HeroDemo />
        </section>

        <section className="journey" aria-labelledby="journey-title">
          <h2 id="journey-title">What happens to a video</h2>
          <ol>
            {STEPS.map((s) => (
              <li key={s.title}>
                <span className="segment" aria-hidden="true" />
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <footer className="footer quiet">
          <span>Built by Anas Iftikhar as a system design project.</span>
          <a href="https://github.com/ANASIFTIKHAR-07/streamvault">Source code and design decisions on GitHub</a>
        </footer>
      </main>
    </>
  );
}
