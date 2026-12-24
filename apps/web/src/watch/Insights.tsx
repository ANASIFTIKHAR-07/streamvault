/** Insights.tsx: for the owner only, under the player: who may watch, numbers, unusual viewing, subtitles. */
import { useEffect, useState } from "react";
import { clock, getViewerReport, redoTranscript, type TranscriptInfo, type ViewerReport } from "../ai/api.js";
import { getStats, type Stats } from "./api.js";
import { Sharing } from "./Sharing.js";

type Tab = "viewers" | "statistics" | "unusual" | "subtitles";
const TABS: { id: Tab; label: string }[] = [
  { id: "viewers", label: "Who can watch" },
  { id: "statistics", label: "Statistics" },
  { id: "unusual", label: "Unusual viewing" },
  { id: "subtitles", label: "Subtitles" },
];

export function Insights({ videoId, ready, transcript, onTranscriptChange }: {
  videoId: string;
  ready: boolean;
  transcript: TranscriptInfo | undefined;
  onTranscriptChange: () => void;
}) {
  const [tab, setTab] = useState<Tab>("viewers");
  const shown = ready ? TABS : TABS.slice(0, 1);
  return (
    <section className="insights" aria-label="For you as the owner">
      <div className="panel">
        <div className="tabs" role="tablist">
          {shown.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} aria-controls={`insights-${t.id}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="tab-body" role="tabpanel" id={`insights-${tab}`}>
          {tab === "viewers" && <Sharing videoId={videoId} />}
          {tab === "statistics" && <StatsView videoId={videoId} />}
          {tab === "unusual" && <Report videoId={videoId} />}
          {tab === "subtitles" && <SubtitleSettings videoId={videoId} info={transcript} onChange={onTranscriptChange} />}
        </div>
      </div>
    </section>
  );
}

function StatsView({ videoId }: { videoId: string }) {
  const [stats, setStats] = useState<Stats | null>();
  useEffect(() => void getStats(videoId).then(setStats, () => setStats(null)), [videoId]);
  if (stats === undefined) return <p className="status-line"><span className="spinner" /> Loading…</p>;
  if (stats === null) return <p className="problem">The statistics can't be loaded right now.</p>;
  if (stats.sessions === 0) return <p className="quiet">Nobody has watched this video in the last 30 days.</p>;
  const seconds = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);
  return (
    <>
      <p className="quiet">The last 30 days.</p>
      <dl className="stats">
        <div><dt>Viewers</dt><dd>{stats.viewers}</dd></div>
        <div><dt>Views</dt><dd>{stats.sessions}</dd></div>
        <div><dt>Watch time</dt><dd>{clock(stats.watchedMs)}</dd></div>
        <div><dt>Stalls</dt><dd>{stats.stalls}</dd></div>
        <div><dt>Start time, typical</dt><dd>{seconds(stats.startupP50Ms)}</dd></div>
        <div><dt>Start time, slowest 5%</dt><dd>{seconds(stats.startupP95Ms)}</dd></div>
      </dl>
    </>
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
    <>
      <p className="quiet">
        Looks for viewing that may mean a shared account or copying: watching many times over, or in two places at once.
        Unusual isn't proof; someone rewatching a hard part looks similar.
      </p>
      {!report && (
        <div className="actions">
          <button className="primary" onClick={() => void load()} disabled={state === "loading"}>
            {state === "loading" ? "Checking…" : "Check the last 14 days"}
          </button>
        </div>
      )}
      {state === "failed" && <p className="problem" role="alert">The check didn't work. Try again later.</p>}
      {report && (
        <>
          <p>{report.summary}</p>
          {report.flagged.length > 0 && (
            <ul className="flagged">
              {report.flagged.map((f) => (
                <li key={f.label}>
                  <span style={{ fontWeight: 620 }}>{f.label}: {f.email}</span>
                  <span className="quiet">{f.reasons.join("; ")}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="quiet">{report.viewersChecked} {report.viewersChecked === 1 ? "viewer" : "viewers"} checked.</p>
        </>
      )}
    </>
  );
}

function SubtitleSettings({ videoId, info, onChange }: { videoId: string; info: TranscriptInfo | undefined; onChange: () => void }) {
  const [language, setLanguage] = useState(info?.language ?? "ur");
  const [problem, setProblem] = useState<string>();
  useEffect(() => info && setLanguage(info.language), [info?.language, info]);
  const busy = info?.status === "pending" || info?.status === "processing";
  async function redo() {
    setProblem(undefined);
    try {
      await redoTranscript(videoId, language);
      onChange();
    } catch {
      setProblem("Subtitles are being made right now. Try again when that's done.");
    }
  }
  return (
    <>
      {info?.status === "failed" && <p className="problem">Making subtitles failed: {info.error}</p>}
      {info?.status === "ready" && (
        <p className="quiet">
          {info.wordCount ?? 0} words, in {info.language === "ur" ? "Urdu (also mixed with English)" : "English"}.
        </p>
      )}
      {busy && <p className="status-line"><span className="spinner" /> Subtitles are being made.</p>}
      {!busy && (
        <div className="actions">
          <label className="field" style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
            Spoken language
            <select value={language} onChange={(e) => setLanguage(e.target.value as "ur" | "en")}>
              <option value="ur">Urdu, also mixed with English</option>
              <option value="en">English</option>
            </select>
          </label>
          <button onClick={() => void redo()}>{info?.status === "failed" ? "Try again" : "Make subtitles again"}</button>
        </div>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </>
  );
}
