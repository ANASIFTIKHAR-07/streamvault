/**
 * run-eval.mjs: the Module 6 evaluation, through the real API, like a viewer would.
 *
 *   node eval/run-eval.mjs <videoId>        (through nginx: http://localhost:8080/api)
 *
 * Signs in as an evaluation account, asks the 20 questions of questions.json and also
 * searches each one, then compares the times with timeline.json, the true start of every
 * topic. Writes results.json and prints the score.
 *
 * Correct, for a question the video answers: the answer's first cited moment is within
 * 30 seconds of the topic's start. For one it doesn't: the answer says "not covered".
 */
import { readFileSync, writeFileSync } from "node:fs";

const here = (f) => new URL(f, import.meta.url);
const API = process.env.EVAL_API ?? "http://localhost:8080/api";
const TOLERANCE_MS = 30_000;
const [videoId] = process.argv.slice(2);
if (!videoId) throw new Error("usage: node eval/run-eval.mjs <videoId>");
const questions = JSON.parse(readFileSync(here("questions.json"), "utf8"));
const timeline = Object.fromEntries(JSON.parse(readFileSync(here("timeline.json"), "utf8")).map((t) => [t.id, t]));

const email = process.env.EVAL_EMAIL, password = process.env.EVAL_PASSWORD;
if (!email || !password) throw new Error("set EVAL_EMAIL and EVAL_PASSWORD (the account that owns the video)");
const login = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
if (!login.ok) throw new Error(`login failed: ${login.status}`);
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
// The AI service is sometimes overloaded for a while (503): wait and ask again, up to 3 times.
const call = async (path, body) => {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
    });
    if (res.ok) return res.json();
    if (res.status !== 503 || attempt === 3) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
};

const near = (ms, topic) => ms !== undefined && Math.abs(ms - timeline[topic].startMs) <= TOLERANCE_MS;
const clock = (ms) => (ms === undefined ? "-" : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`);
const results = [];
for (const { q, topic } of questions) {
  const started = Date.now();
  const answer = await call(`/videos/${videoId}/ask`, { question: q });
  const ms = Date.now() - started;
  const { results: hits } = await call(`/search?${new URLSearchParams({ q, videoId })}`);
  const cited = answer.citations[0]?.startMs;
  const answerOk = topic ? answer.covered && near(cited, topic) : !answer.covered;
  const searchOk = topic ? near(hits[0]?.startMs, topic) : null;
  results.push({ q, topic, expectedMs: topic ? timeline[topic].startMs : null, covered: answer.covered, citedMs: cited ?? null, searchTopMs: hits[0]?.startMs ?? null, answerOk, searchOk, answer: answer.answer, ms });
  console.log(`${answerOk ? "✔" : "✘"} ${q}\n    expected ${topic ? clock(timeline[topic].startMs) : "not covered"} · answer ${answer.covered ? clock(cited) : "not covered"} · search ${clock(hits[0]?.startMs)} · ${ms} ms`);
}
const covered = results.filter((r) => r.topic);
const score = {
  answers: `${results.filter((r) => r.answerOk).length}/${results.length}`,
  answered: `${covered.filter((r) => r.answerOk).length}/${covered.length}`,
  notCovered: `${results.filter((r) => !r.topic && r.answerOk).length}/${results.length - covered.length}`,
  searchTop1: `${covered.filter((r) => r.searchOk).length}/${covered.length}`,
  medianMs: results.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(results.length / 2)],
};
writeFileSync(here("results.json"), JSON.stringify({ ranAt: new Date().toISOString(), videoId, score, results }, null, 1));
console.log("\nscore", score);
