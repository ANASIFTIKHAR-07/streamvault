/**
 * upload.mjs: upload eval/lecture.mp4 through the real upload API, as English speech.
 *   node --env-file=.env eval/upload.mjs        → prints the new video's id
 * Creates the evaluation account on first use (EVAL_EMAIL / EVAL_PASSWORD in .env).
 */
import { readFileSync } from "node:fs";

const API = process.env.EVAL_API ?? "http://localhost:8080/api";
const { EVAL_EMAIL: email, EVAL_PASSWORD: password } = process.env;
const json = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

await fetch(`${API}/auth/signup`, json({ email, password })); // 409 when it exists: fine
const login = await fetch(`${API}/auth/login`, json({ email, password }));
if (!login.ok) throw new Error(`login failed: ${login.status}`);
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const post = async (path, body) => {
  const res = await fetch(`${API}${path}`, { ...json(body), headers: { "content-type": "application/json", cookie } });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
};

const file = readFileSync(new URL("lecture.mp4", import.meta.url));
const plan = await post("/uploads", {
  title: "Backend and JavaScript fundamentals (evaluation)",
  filename: "lecture.mp4",
  contentType: "video/mp4",
  sizeBytes: file.length,
  spokenLanguage: "en",
});
const numbers = Array.from({ length: plan.totalParts }, (_, i) => i + 1);
const { parts } = await post(`/uploads/${plan.videoId}/part-urls`, { partNumbers: numbers });
for (const part of parts) {
  const from = (part.partNumber - 1) * plan.partSizeBytes;
  const res = await fetch(part.url, { method: "PUT", body: file.subarray(from, from + part.sizeBytes) });
  if (!res.ok) throw new Error(`part ${part.partNumber}: ${res.status}`);
}
await post(`/uploads/${plan.videoId}/complete`, {});
console.log(plan.videoId);
