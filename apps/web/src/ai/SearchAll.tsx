/** SearchAll.tsx: search what is said in every video you may watch. */
import { useState, type FormEvent } from "react";
import { clock, direction, searchSpeech, type SearchResult } from "./api.js";

export function SearchAll() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>();
  const [problem, setProblem] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setProblem(undefined);
    try {
      setResults(await searchSpeech(q.trim()));
    } catch {
      setProblem("Search didn't work. Please try again.");
    }
  }
  return (
    <section aria-label="Search all videos">
      <h2>Search inside your videos</h2>
      <form className="inline" onSubmit={submit}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Where are closures explained?" minLength={2} maxLength={200} required />
        <button>Search</button>
      </form>
      {problem && <p className="problem" role="alert">{problem}</p>}
      {results && results.length === 0 && <p className="quiet">Nothing found.</p>}
      {results && results.length > 0 && (
        <ul className="hits">
          {results.map((r, i) => (
            <li key={i}>
              <a href={`/watch/${r.videoId}?t=${Math.floor(r.startMs / 1000)}`}>{clock(r.startMs)}</a>
              <span>
                <span className="name">{r.videoTitle}</span> <span dir={direction(r.text)}>{r.text}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
