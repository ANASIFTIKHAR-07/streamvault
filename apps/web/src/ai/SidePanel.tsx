/**
 * SidePanel.tsx: beside the player. Chapters, the whole transcript following along with
 * the video, and questions answered with the moments they come from.
 */
import { memo, useEffect, useRef, useState, type FormEvent } from "react";
import { PermanentError } from "../http.js";
import { askVideo, clock, direction, getLines, searchSpeech, type Answer, type Chapter, type Line, type SearchResult, type TranscriptInfo } from "./api.js";
import { hasLines } from "./useTranscript.js";

type Seek = (ms: number) => void;
type Tab = "chapters" | "transcript" | "ask";

const STAGE: Record<string, string> = {
  transcribing: "Turning speech into text…",
  indexing: "Preparing search…",
  chapters: "Writing chapters…",
};

export function SidePanel({ videoId, info, timeMs, seek, subtitlesVersion }: {
  videoId: string;
  info: TranscriptInfo | undefined;
  timeMs: number;
  seek: Seek;
  subtitlesVersion: number;
}) {
  const [tab, setTab] = useState<Tab>("chapters");
  const ready = hasLines(info);
  const tabs: { id: Tab; label: string }[] = [
    { id: "chapters", label: "Chapters" },
    { id: "transcript", label: "Transcript" },
    { id: "ask", label: "Ask" },
  ];
  return (
    <aside className="panel side" aria-label="About this video">
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {!ready && <Waiting info={info} />}
        {ready && tab === "chapters" && <Chapters chapters={info!.chapters} timeMs={timeMs} seek={seek} writing={info!.status !== "ready"} />}
        {ready && tab === "transcript" && <Transcript videoId={videoId} timeMs={timeMs} seek={seek} version={subtitlesVersion} />}
        {ready && tab === "ask" && <Ask videoId={videoId} chapters={info!.chapters} seek={seek} />}
      </div>
    </aside>
  );
}

function Waiting({ info }: { info: TranscriptInfo | undefined }) {
  if (!info) return <p className="status-line"><span className="spinner" /> Loading…</p>;
  if (info.status === "failed") return <p className="quiet">Subtitles, chapters and questions aren't available for this video.</p>;
  if (info.status === "none") return <p className="quiet">This video has no subtitles yet.</p>;
  return (
    <div className="status-line" role="status">
      <span className="spinner" />
      <span>{info.stage ? STAGE[info.stage] : "Waiting to start…"} Chapters, the transcript and questions appear here when it's done.</span>
    </div>
  );
}

function Chapters({ chapters, timeMs, seek, writing }: { chapters: Chapter[]; timeMs: number; seek: Seek; writing: boolean }) {
  const current = chapters.findLastIndex((c) => c.startMs <= timeMs);
  if (chapters.length === 0) {
    return writing ? <p className="status-line"><span className="spinner" /> Writing chapters…</p> : <p className="quiet">No chapters for this video.</p>;
  }
  return (
    <ol className="chapters">
      {chapters.map((c, i) => (
        <li key={c.chapterNo} className={i === current ? "current" : undefined}>
          <button onClick={() => seek(c.startMs)} aria-current={i === current ? "true" : undefined}>
            <span className="stamp">{clock(c.startMs)}</span>
            <span className="title" dir={direction(c.title)}>{c.title}</span>
            {c.summary && <span className="summary" dir={direction(c.summary)}>{c.summary}</span>}
            {c.topics.length > 0 && <span className="topics">{c.topics.map((t) => <span key={t}>{t}</span>)}</span>}
          </button>
        </li>
      ))}
    </ol>
  );
}

function Transcript({ videoId, timeMs, seek, version }: { videoId: string; timeMs: number; seek: Seek; version: number }) {
  const [lines, setLines] = useState<Line[]>();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchResult[]>();
  const [state, setState] = useState<"idle" | "searching" | "failed">("idle");
  const [follow, setFollow] = useState(true);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const stop = new AbortController();
    getLines(videoId, stop.signal).then(setLines, () => stop.signal.aborted || setLines([]));
    return () => stop.abort();
  }, [videoId, version]);

  const current = lines ? lines.findLastIndex((l) => l.startMs <= timeMs) : -1;

  // Keep the line being spoken in view, unless the viewer scrolled away to read.
  useEffect(() => {
    if (!follow || current < 0) return;
    list.current?.children[current]?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [current, follow]);

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return setHits(undefined);
    setState("searching");
    try {
      setHits(await searchSpeech(query.trim(), videoId));
      setState("idle");
    } catch {
      setState("failed");
    }
  }

  return (
    <>
      <form className="inline" onSubmit={search} role="search">
        <input type="search" value={query} onChange={(e) => (setQuery(e.target.value), !e.target.value && setHits(undefined))} placeholder="Where is it said?" aria-label="Search in this video" maxLength={200} />
        <button disabled={state === "searching"}>Search</button>
      </form>
      {state === "failed" && <p className="problem" role="alert">Search didn't work. Try again in a moment.</p>}
      {hits && (
        <section aria-label="Search results">
          {hits.length === 0 ? (
            <p className="quiet">Nothing found. Try other words, or ask a question in the Ask tab.</p>
          ) : (
            <ul className="hits">
              {hits.map((h, i) => (
                <li key={i}>
                  <button className="stamp" onClick={() => seek(h.startMs)}>{clock(h.startMs)}</button>
                  <span className="quiet" dir={direction(h.text)}>{h.text}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {lines === undefined && <p className="status-line"><span className="spinner" /> Loading the transcript…</p>}
      {lines?.length === 0 && <p className="quiet">Nobody speaks in this video.</p>}
      {lines && lines.length > 0 && (
        <>
          <ol className="lines" ref={list} onWheel={() => setFollow(false)} onTouchMove={() => setFollow(false)}>
            {lines.map((l, i) => (
              <LineRow key={i} line={l} current={i === current} seek={seek} />
            ))}
          </ol>
          {!follow && (
            <button className="follow" onClick={() => setFollow(true)}>Follow the video</button>
          )}
        </>
      )}
    </>
  );
}

const LineRow = memo(function LineRow({ line, current, seek }: { line: Line; current: boolean; seek: Seek }) {
  return (
    <li className={current ? "current" : undefined}>
      <button onClick={() => seek(line.startMs)} aria-current={current ? "true" : undefined}>
        <span className="stamp">{clock(line.startMs)}</span>
        <span dir={direction(line.text)}>{line.text}</span>
      </button>
    </li>
  );
});

type Exchange = { question: string; answer?: Answer; problem?: string };

function Ask({ videoId, chapters, seek }: { videoId: string; chapters: Chapter[]; seek: Seek }) {
  const [question, setQuestion] = useState("");
  const [history, setHistory] = useState<Exchange[]>([]);
  const busy = history.at(-1) !== undefined && !history.at(-1)!.answer && !history.at(-1)!.problem;
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => end.current?.scrollIntoView({ block: "end", behavior: "smooth" }), [history]);

  async function ask(text: string) {
    const q = text.trim();
    if (q.length < 3 || busy) return;
    setQuestion("");
    setHistory((h) => [...h, { question: q }]);
    let result: Partial<Exchange>;
    try {
      result = { answer: await askVideo(videoId, q) };
    } catch (err) {
      result = {
        problem: err instanceof PermanentError
          ? "That question couldn't be answered."
          : "The AI is busy, or you've asked a lot in the last hour. Try again later.",
      };
    }
    setHistory((h) => h.map((x, i) => (i === h.length - 1 ? { ...x, ...result } : x)));
  }

  // Suggested questions from the chapters, so the first one costs no thinking
  const suggestions = chapters.slice(1, 4).map((c) => `What does it say about ${c.title.toLowerCase()}?`);

  return (
    <>
      {history.length === 0 && (
        <div style={{ display: "grid", gap: "0.75rem" }}>
          <p className="quiet">
            Ask anything about this video. Answers come only from what is said in it, and link to the moments they're based on.
          </p>
          {suggestions.length > 0 && (
            <div className="suggestions">
              {suggestions.map((s) => (
                <button key={s} onClick={() => void ask(s)}>{s}</button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="ask-history" aria-live="polite">
        {history.map((x, i) => (
          <div key={i} style={{ display: "grid", gap: "0.6rem" }}>
            <p className="ask-question" dir={direction(x.question)}>{x.question}</p>
            {!x.answer && !x.problem && <p className="status-line"><span className="spinner" /> Looking through the video…</p>}
            {x.problem && <p className="problem">{x.problem}</p>}
            {x.answer && <AnswerCard answer={x.answer} seek={seek} />}
          </div>
        ))}
        <div ref={end} />
      </div>
      <form
        className="inline"
        style={{ position: "sticky", bottom: 0, background: "var(--bg-raised)", paddingTop: "0.5rem" }}
        onSubmit={(e) => (e.preventDefault(), void ask(question))}
      >
        <input type="text" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="What is a closure?" aria-label="Your question" minLength={3} maxLength={500} required />
        <button className="primary" disabled={busy}>Ask</button>
      </form>
    </>
  );
}

function AnswerCard({ answer, seek }: { answer: Answer; seek: Seek }) {
  if (!answer.covered) {
    return (
      <div className="answer not-covered">
        <p>This video doesn't cover that.</p>
        <p className="quiet">Rather than guess, StreamVault only answers from what is said in the video.</p>
      </div>
    );
  }
  return (
    <div className="answer">
      <p dir={direction(answer.answer)}>{answer.answer}</p>
      <ul className="hits">
        {answer.citations.map((c) => (
          <li key={c.startMs}>
            <button className="stamp" onClick={() => seek(c.startMs)}>{clock(c.startMs)}</button>
            <q dir={direction(c.quote)}>{c.quote}</q>
          </li>
        ))}
      </ul>
      <p className="quiet">Written by AI from the transcript. Check the moments it links to.</p>
    </div>
  );
}
