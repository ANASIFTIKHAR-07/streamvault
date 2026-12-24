/**
 * HeroDemo.tsx: the hero's one moment of motion. A question is typed, the answer appears,
 * and the playhead glides to the moment it came from. It plays once; with reduced motion
 * it shows the end straight away. Drawn in HTML from the real evaluation lecture's
 * chapters, so it shows what the product really does.
 */
import { useEffect, useState } from "react";

const DURATION = 228; // seconds: the evaluation lecture, 3:48
const CHAPTERS = [
  { start: 0, title: "Introduction" },
  { start: 19, title: "Closures" },
  { start: 42, title: "The event loop" },
  { start: 66, title: "Promises and async/await" },
  { start: 92, title: "The useEffect hook" },
  { start: 115, title: "Database indexes" },
  { start: 141, title: "HTTP caching" },
  { start: 166, title: "Rate limiting" },
  { start: 190, title: "Storing passwords" },
];
const QUESTION = "Where are closures explained?";
const ANSWER_AT = 21;

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function HeroDemo() {
  const [typed, setTyped] = useState(() => (reduced() ? QUESTION.length : 0));
  const [answered, setAnswered] = useState(reduced);
  const [time, setTime] = useState(() => (reduced() ? ANSWER_AT : 154));
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (reduced()) return;
    setTyped(0);
    setAnswered(false);
    setTime(154);
    const timers: number[] = [];
    for (let i = 1; i <= QUESTION.length; i++) timers.push(window.setTimeout(() => setTyped(i), 900 + i * 45));
    const done = 900 + QUESTION.length * 45 + 500;
    timers.push(window.setTimeout(() => setAnswered(true), done));
    timers.push(window.setTimeout(() => setTime(ANSWER_AT), done + 250));
    return () => timers.forEach(clearTimeout);
  }, [round]);

  const current = CHAPTERS.findLastIndex((c) => c.start <= time);
  const caption = answered ? "A closure remembers the variables around it." : "Cache control says how long it may be kept.";

  return (
    <figure className="demo" aria-label="A question about a lecture, answered with the moment it is explained">
      <div className="screen-frame">
        <div className="demo-picture">
          <div className="demo-slide" style={{ opacity: answered ? 1 : 0.35, transition: "opacity .6s" }}>
            <p className="display">{answered ? "Closures" : "HTTP caching"}</p>
            <div className="demo-code" aria-hidden="true">
              {answered
                ? "function counter() {\n  let count = 0;\n  return () => ++count;\n}"
                : "Cache-Control: public,\n  max-age=31536000, immutable"}
            </div>
          </div>
          <p className="demo-caption">{caption}</p>
        </div>
        <div className="bar-wrap" style={{ position: "static", background: "#05070e", padding: "0.6rem 0.9rem" }}>
          <div className="timeline" aria-hidden="true">
            <div className="track">
              {CHAPTERS.map((c, i) => {
                const end = CHAPTERS[i + 1]?.start ?? DURATION;
                const played = Math.min(1, Math.max(0, (time - c.start) / (end - c.start)));
                return (
                  <div key={c.start} className={`chapter${i === current && answered ? " hovered" : ""}`} style={{ flex: end - c.start }}>
                    <div className="played" style={{ width: `${played * 100}%`, transition: "width 1.1s cubic-bezier(.6,0,.2,1)" }} />
                  </div>
                );
              })}
            </div>
          </div>
          <div className="controls" aria-hidden="true">
            <span className="clock"><b>{clock(time)}</b> / {clock(DURATION)}</span>
            <span className="chapter-name">{CHAPTERS[current]?.title}</span>
          </div>
        </div>
      </div>
      <div className="demo-ask">
        <p className={`bubble question${typed < QUESTION.length ? " typing" : ""}`}>
          {QUESTION.slice(0, typed) || "\u00a0"}
        </p>
        {answered && (
          <p className="bubble reply">
            Closures are explained at <span className="jump">0:21</span>: “a function that remembers the
            variables from the place where it was created.”
          </p>
        )}
        {answered && !reduced() && (
          <button className="plain" style={{ justifySelf: "start", minHeight: "2rem" }} onClick={() => setRound((n) => n + 1)}>
            Play again
          </button>
        )}
      </div>
    </figure>
  );
}
