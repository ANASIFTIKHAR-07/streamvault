/**
 * Library.tsx: the home page when signed in. Search inside every video you may watch,
 * then your videos, the ones shared with you, and the demo videos.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Account } from "../account/api.js";
import { clock, direction, searchSpeech, type SearchResult } from "../ai/api.js";
import { listVideos, thumbnailUrl, type VideoSummary } from "../upload/api.js";
import { Film, Search, Upload } from "../ui/icons.js";
import { UploadDialog, type UploadDialogHandle } from "./UploadDialog.js";

const BUSY = new Set(["uploading", "uploaded", "processing"]);
const STATE: Record<string, string> = {
  uploading: "Uploading",
  uploaded: "Waiting",
  processing: "Processing",
  failed: "Failed",
};

/** Asks again every 4 seconds while something is still being processed. */
function useVideos() {
  const [videos, setVideos] = useState<VideoSummary[]>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    let timer: number | undefined;
    listVideos(stop.signal).then(
      (list) => {
        setVideos(list);
        if (list.some((v) => BUSY.has(v.status))) timer = window.setTimeout(() => setRound((n) => n + 1), 4_000);
      },
      () => stop.signal.aborted || setVideos((v) => v ?? []),
    );
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [round]);
  return { videos, refresh: () => setRound((n) => n + 1) };
}

export function Library({ account }: { account: Account }) {
  const { videos, refresh } = useVideos();
  const upload = useRef<UploadDialogHandle>(null);
  const [uploadLabel, setUploadLabel] = useState<string>();

  const mine = videos?.filter((v) => v.role === "owner") ?? [];
  const shared = videos?.filter((v) => v.role === "viewer" && !v.showcase) ?? [];
  const demo = videos?.filter((v) => v.role === "viewer" && v.showcase) ?? [];

  return (
    <>
      <div className="page-head">
        <h1>{account.guest ? "Demo library" : "Your library"}</h1>
        {!account.guest && (
          <button className="primary" onClick={() => upload.current?.open()}>
            <Upload /> {uploadLabel ?? "Upload video"}
          </button>
        )}
      </div>
      {!account.guest && (
        <UploadDialog ref={upload} onProgressLabel={setUploadLabel} onUploaded={refresh} />
      )}

      {videos && videos.length > 0 && <SearchAll />}

      {videos === undefined && <p className="status-line"><span className="spinner" /> Loading your videos…</p>}

      {videos?.length === 0 && (
        <div className="empty">
          <Film />
          <p>{account.guest ? "There are no demo videos yet." : "No videos yet. Upload one to get subtitles, chapters and answers to questions about it."}</p>
          {!account.guest && <button className="primary" onClick={() => upload.current?.open()}><Upload /> Upload video</button>}
        </div>
      )}

      {demo.length > 0 && <Shelf title={account.guest ? "Watch, search and ask" : "Demo videos"} videos={demo} />}
      {mine.length > 0 && <Shelf title="Your videos" videos={mine} />}
      {shared.length > 0 && <Shelf title="Shared with you" videos={shared} />}
    </>
  );
}

function Shelf({ title, videos }: { title: string; videos: VideoSummary[] }) {
  return (
    <section className="shelf" aria-label={title}>
      <h2>{title}</h2>
      <ul className="cards">
        {videos.map((v) => (
          <li key={v.videoId}>
            <VideoCard video={v} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function VideoCard({ video }: { video: VideoSummary }) {
  const [broken, setBroken] = useState(false);
  const playable = video.status === "ready";
  const showImage = playable && !broken;
  const body = (
    <>
      <div className="thumb">
        {showImage ? (
          <img src={thumbnailUrl(video.videoId)} alt="" loading="lazy" onError={() => setBroken(true)} />
        ) : (
          <span className="placeholder"><Film /></span>
        )}
        {STATE[video.status] && <span className="state">{STATE[video.status]}</span>}
        {video.durationMs !== null && playable && <span className="badge">{clock(video.durationMs)}</span>}
      </div>
      <span className="title">{video.title}</span>
      <span className="quiet">{added(video.createdAt)}</span>
    </>
  );
  return video.status === "uploading" ? <div className="card">{body}</div> : <a className="card" href={`/watch/${video.videoId}`}>{body}</a>;
}

const added = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return "Added today";
  if (days === 1) return "Added yesterday";
  if (days < 30) return `Added ${days} days ago`;
  return `Added ${new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
};

function SearchAll() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>();
  const [state, setState] = useState<"idle" | "searching" | "failed">("idle");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setState("searching");
    try {
      setResults(await searchSpeech(q.trim()));
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <section className="search-all" aria-label="Search inside your videos">
      <form className="inline" onSubmit={submit} role="search">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search what's said in your videos, like “closures” or “where is caching explained?”"
          aria-label="Search what's said in your videos"
          minLength={2}
          maxLength={200}
          required
        />
        <button className="large" disabled={state === "searching"}><Search /> {state === "searching" ? "Searching…" : "Search"}</button>
      </form>
      {state === "failed" && <p className="problem" role="alert">Search didn't work. Try again in a moment.</p>}
      {results?.length === 0 && <p className="quiet">Nothing found. Try other words, or a question.</p>}
      {results && results.length > 0 && (
        <ul className="hits">
          {results.map((r, i) => (
            <li key={i}>
              <a className="stamp" href={`/watch/${r.videoId}?t=${Math.floor(r.startMs / 1000)}`}>{clock(r.startMs)}</a>
              <span>
                <span className="name" style={{ fontWeight: 620 }}>{r.videoTitle}</span>
                <br />
                <span className="quiet" dir={direction(r.text)}>{r.text}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
