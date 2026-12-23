/** WatchPage.tsx: the player, and for the owner also sharing and statistics. */
import { useCallback, useEffect, useRef, useState } from "react";
import { subtitlesUrl } from "../ai/api.js";
import { Transcript } from "../ai/Transcript.js";
import { Processing, useVideoStatus } from "../upload/Processing.js";
import type { Account } from "../account/api.js";
import { getStats, type Stats } from "./api.js";
import { Sharing } from "./Sharing.js";
import { Watermark } from "./Watermark.js";
import { AUTO, usePlayer } from "./usePlayer.js";

// A search result or citation links to /watch/<id>?t=<seconds>
const startAt = Number(new URLSearchParams(location.search).get("t"));
const START_AT_MS = Number.isFinite(startAt) && startAt > 0 ? startAt * 1000 : undefined;

export default function WatchPage({ videoId, account }: { videoId: string; account: Account }) {
  const video = useVideoStatus(videoId);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Changes when subtitles appear, so the browser loads the new file.
  const [subtitlesVersion, setSubtitlesVersion] = useState(0);
  const onSubtitles = useCallback(() => setSubtitlesVersion((n) => n + 1), []);
  const seek = useCallback((ms: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = ms / 1000;
    void v.play().catch(() => {}); // the browser may require a click first
    v.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);
  return (
    <main className="watch">
      <header>
        <p className="brand">
          <a href="/">StreamVault</a>
        </p>
        <h1>{video === "missing" ? "This video isn't available" : (video?.title ?? "\u00a0")}</h1>
      </header>
      {video === "missing" && (
        <p>
          It doesn't exist, or {account.email} doesn't have access. Ask the owner to give you access.{" "}
          <a href="/">See your videos</a>
        </p>
      )}
      {video && video !== "missing" && (
        <>
          {video.status === "ready" && (
            <Player
              videoId={videoId}
              durationMs={video.durationMs}
              account={account}
              videoRef={videoRef}
              subtitlesVersion={subtitlesVersion}
            />
          )}
          {video.status === "ready" && (
            <Transcript videoId={videoId} owner={video.role === "owner"} seek={seek} onReady={onSubtitles} />
          )}
          {video.status !== "ready" && <Processing video={video} />}
          {video.role === "owner" && <Sharing videoId={videoId} />}
          {video.role === "owner" && video.status === "ready" && <StatsPanel videoId={videoId} />}
        </>
      )}
    </main>
  );
}

const BLOCKED: Record<string, string> = {
  other_device: "Your account is playing on another device.",
  not_found: "You no longer have access to this video.",
};

function Player({ videoId, durationMs, account, videoRef: ref, subtitlesVersion }: {
  videoId: string;
  durationMs: number | null;
  account: Account;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  subtitlesVersion: number;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const { view, choose, retry } = usePlayer(ref, videoId, durationMs, START_AT_MS);
  const [dismissed, setDismissed] = useState(false);

  function restart() {
    ref.current!.currentTime = 0;
    setDismissed(true);
  }

  // The whole stage goes full screen, not just the <video>: otherwise the watermark
  // would stay behind.
  function toggleFullScreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.current?.requestFullscreen();
  }

  return (
    <section aria-label="Player">
      <div className="stage" ref={stage}>
        <video
          ref={ref}
          controls
          controlsList="nofullscreen nodownload"
          disablePictureInPicture
          playsInline
          onDoubleClick={toggleFullScreen}
        >
          {/* The browser shows these itself, also in our full-screen mode. Empty until ready. */}
          <track
            key={subtitlesVersion}
            kind="subtitles"
            label="Subtitles"
            src={`${subtitlesUrl(videoId)}?v=${subtitlesVersion}`}
            default
          />
        </video>
        <Watermark text={`${account.email} · ${account.id.slice(0, 8)}`} />
        {view.blocked && (
          <div className="blocked" role="alert">
            <p>{BLOCKED[view.blocked] ?? "This video can't be played right now."}</p>
            {view.blocked === "other_device" && (
              <button className="primary" onClick={() => retry(true)}>Watch here</button>
            )}
          </div>
        )}
      </div>
      {view.problem && <p className="problem" role="alert">{view.problem}</p>}
      <div className="player-bar">
        {view.resumedAtMs > 0 && !dismissed && !view.blocked && (
          <p>
            Continuing at {clock(view.resumedAtMs)}.{" "}
            <button onClick={restart}>Start from the beginning</button>
          </p>
        )}
        {view.qualities.length > 0 && !view.blocked && (
          <label>
            Quality
            <select value={view.chosen} onChange={(e) => choose(Number(e.target.value))}>
              <option value={AUTO}>
                Auto{view.chosen === AUTO && view.current ? ` (${view.current})` : ""}
              </option>
              {view.qualities.toReversed().map((q) => (
                <option key={q.level} value={q.level}>{q.name}</option>
              ))}
            </select>
          </label>
        )}
        {document.fullscreenEnabled && <button onClick={toggleFullScreen}>Full screen</button>}
      </div>
    </section>
  );
}

function StatsPanel({ videoId }: { videoId: string }) {
  const [stats, setStats] = useState<Stats>();
  useEffect(() => void getStats(videoId).then(setStats, () => {}), [videoId]);
  if (!stats || stats.sessions === 0) return null;
  const seconds = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);
  return (
    <section aria-label="Statistics">
      <h2>Last 30 days</h2>
      <dl className="stats">
        <div><dt>Viewers</dt><dd>{stats.viewers}</dd></div>
        <div><dt>Views</dt><dd>{stats.sessions}</dd></div>
        <div><dt>Watch time</dt><dd>{clock(stats.watchedMs)}</dd></div>
        <div><dt>Stalls</dt><dd>{stats.stalls}</dd></div>
        <div><dt>Startup, half of views</dt><dd>{seconds(stats.startupP50Ms)}</dd></div>
        <div><dt>Startup, 95% of views</dt><dd>{seconds(stats.startupP95Ms)}</dd></div>
      </dl>
    </section>
  );
}

/** 83000 → "1:23", 3723000 → "1:02:03" */
function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
