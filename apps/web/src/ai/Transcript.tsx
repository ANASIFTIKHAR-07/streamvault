/**
 * Transcript.tsx: below the player. Chapters, search in this video, questions, and for
 * the owner the transcript's status and the viewer report.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { PermanentError } from "../http.js";
import {
  askVideo,
  clock,
  direction,
  getTranscript,
  getViewerReport,
  redoTranscript,
  searchSpeech,
  type Answer,
  type SearchResult,
  type TranscriptInfo,
  type ViewerReport,
} from "./api.js";

type Seek = (ms: number) => void;
type Props = { videoId: string; owner: boolean; seek: Seek; onReady: () => void };

const STAGE: Record<string, string> = {
  transcribing: "turning speech into text…",
  indexing: "preparing search…",
  chapters: "writing chapters…",
};

/** Asks again every few seconds while the work is going on. */
function useTranscript(videoId: string, onReady: () => void) {
  const [info, setInfo] = useState<TranscriptInfo>();
  const [round, setRound] = useState(0);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    const stop = new AbortController();
    let timer: number | undefined;
    let before: string | undefined;
    const load = async () => {
      try {
        const next = await getTranscript(videoId, stop.signal);
        // Subtitles exist from the "chapters" stage on: tell the player to load them.
        const hasLines = next.status === "ready" || next.stage === "chapters";
        if (hasLines && before !== undefined && before !== "lines") ready.current();
        before = hasLines ? "lines" : next.status;
        setInfo(next);
        if (next.status === "pending" || next.status === "processing") timer = window.setTimeout(load, 4_000);
      } catch {
        if (!stop.signal.aborted) timer = window.setTimeout(load, 10_000);
      }
    };
    void load();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [videoId, round]);
  return { info, reload: () => setRound((n) => n + 1) };
}

export function Transcript({ videoId, owner, seek, onReady }: Props) {
  const { info, reload } = useTranscript(videoId, onReady);
  if (!info) return null;
  const busy = info.status === "pending" || info.status === "processing";
  const searchable = info.status === "ready" || info.stage === "chapters";
  return (
    <>
      {busy && (
        <p className="quiet" role="status">
          Subtitles and search: {info.stage ? STAGE[info.stage] : "waiting to start…"}
        </p>
      )}
      {owner && <OwnerControls videoId={videoId} info={info} onChange={reload} />}
      {info.chapters.length > 0 && <Chapters info={info} seek={seek} />}
      {searchable && (
        <>
          <SearchHere videoId={videoId} seek={seek} />
          <Ask videoId={videoId} seek={seek} />
        </>
      )}
      {owner && <Report videoId={videoId} />}
    </>
  );
}

function Chapters({ info, seek }: { info: TranscriptInfo; seek: Seek }) {
  return (
    <section aria-label="Chapters" className="chapters">
      <h2>Chapters</h2>
      <ol>
        {info.chapters.map((c) => (
          <li key={c.chapterNo}>
            <button className="time" onClick={() => seek(c.startMs)}>{clock(c.startMs)}</button>
            <div dir={direction(c.title)}>
              <p className="name">{c.title}</p>
              <p className="quiet">{c.summary}</p>
              {c.topics.length > 0 && (
                <p className="topics">{c.topics.map((t) => <span key={t}>{t}</span>)}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function SearchHere({ videoId, seek }: { videoId: string; seek: Seek }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>();
  const [problem, setProblem] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setProblem(undefined);
    try {
      setResults(await searchSpeech(q.trim(), videoId));
    } catch {
      setProblem("Search didn't work. Please try again.");
    }
  }
  return (
    <section aria-label="Search in this video">
      <h2>Where is it said?</h2>
      <form className="inline" onSubmit={submit}>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="closures, useEffect, …"
          aria-label="Search in this video"
          minLength={2}
          maxLength={200}
          required
        />
        <button>Search</button>
      </form>
      {problem && <p className="problem" role="alert">{problem}</p>}
      {results?.length === 0 && <p className="quiet">Nothing found.</p>}
      {results && results.length > 0 && (
        <ul className="hits">
          {results.map((r, i) => (
            <li key={i}>
              <button className="time" onClick={() => seek(r.startMs)}>{clock(r.startMs)}</button>
              <span dir={direction(r.text)}>{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Ask({ videoId, seek }: { videoId: string; seek: Seek }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer>();
  const [state, setState] = useState<"idle" | "asking" | "failed" | "busy">("idle");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setState("asking");
    setAnswer(undefined);
    try {
      setAnswer(await askVideo(videoId, question.trim()));
      setState("idle");
    } catch (err) {
      setState(err instanceof PermanentError ? "failed" : "busy");
    }
  }
  return (
    <section aria-label="Ask about this video">
      <h2>Ask about this video</h2>
      <form className="inline" onSubmit={submit}>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="What is a closure?"
          aria-label="Your question"
          minLength={3}
          maxLength={500}
          required
        />
        <button className="primary" disabled={state === "asking"}>
          {state === "asking" ? "Thinking…" : "Ask"}
        </button>
      </form>
      {state === "failed" && <p className="problem" role="alert">That question couldn't be answered.</p>}
      {state === "busy" && (
        <p className="problem" role="alert">The AI is busy, or you've asked a lot. Please try again later.</p>
      )}
      {answer && (
        <div className="answer">
          <p dir={direction(answer.answer)}>{answer.answer}</p>
          {answer.citations.length > 0 && (
            <ul className="hits">
              {answer.citations.map((c) => (
                <li key={c.startMs}>
                  <button className="time" onClick={() => seek(c.startMs)}>{clock(c.startMs)}</button>
                  <q dir={direction(c.quote)}>{c.quote}</q>
                </li>
              ))}
            </ul>
          )}
          {answer.covered && (
            <p className="quiet">Written by AI from what is said in the video. Check the moments it links to.</p>
          )}
        </div>
      )}
    </section>
  );
}

function OwnerControls({ videoId, info, onChange }: { videoId: string; info: TranscriptInfo; onChange: () => void }) {
  const [language, setLanguage] = useState(info.language);
  const [problem, setProblem] = useState<string>();
  const busy = info.status === "pending" || info.status === "processing";
  async function redo() {
    setProblem(undefined);
    try {
      await redoTranscript(videoId, language);
      onChange();
    } catch {
      setProblem("It's being worked on right now. Try again when it's done.");
    }
  }
  return (
    <section aria-label="Subtitle settings" className="owner-transcript">
      {info.status === "failed" && <p className="problem">Subtitles and search failed: {info.error}</p>}
      {info.status === "ready" && (
        <p className="quiet">
          Subtitles: {info.wordCount ?? 0} words, in{" "}
          {info.language === "ur" ? "Urdu (also mixed with English)" : "English"}.
        </p>
      )}
      {!busy && (
        <div className="actions">
          <label className="inline-label">
            Speech
            <select value={language} onChange={(e) => setLanguage(e.target.value as "ur" | "en")}>
              <option value="ur">Urdu / mixed</option>
              <option value="en">English</option>
            </select>
          </label>
          <button onClick={() => void redo()}>
            {info.status === "failed" ? "Try again" : "Make subtitles again"}
          </button>
        </div>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </section>
  );
}

function Report({ videoId }: { videoId: string }) {
  const [report, setReport] = useState<ViewerReport>();
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  async function load() {
    setState("loading");
    try {
      setReport(await getViewerReport(videoId));
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <section aria-label="Unusual viewing">
      <h2>Unusual viewing</h2>
      {!report && (
        <div className="actions">
          <button onClick={() => void load()} disabled={state === "loading"}>
            {state === "loading" ? "Checking…" : "Check the last 14 days"}
          </button>
        </div>
      )}
      {state === "failed" && <p className="problem" role="alert">The check didn't work. Please try again later.</p>}
      {report && (
        <>
          <p>{report.summary}</p>
          {report.flagged.length > 0 && (
            <ul className="flagged">
              {report.flagged.map((f) => (
                <li key={f.label}>
                  <span className="name">{f.label}: {f.email}</span>
                  <span className="quiet">{f.reasons.join(" · ")}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="quiet">
            {report.viewersChecked} viewers checked. Unusual isn't proof: someone rewatching a hard part looks similar.
          </p>
        </>
      )}
    </section>
  );
}
