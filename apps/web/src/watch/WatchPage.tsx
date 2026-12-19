/** WatchPage.tsx: the player, the quality menu and a few statistics. */
import { useEffect, useRef, useState } from "react";
import { Processing, useVideoStatus } from "../upload/Processing.js";
import { getStats, type Stats } from "./api.js";
import { AUTO, usePlayer } from "./usePlayer.js";

export default function WatchPage({ videoId }: { videoId: string }) {
  const video = useVideoStatus(videoId);
  return (
    <main className="watch">
      <header>
        <p className="brand">
          <a href="/">StreamVault</a>
        </p>
        <h1>{video === "missing" ? "Video not found" : (video?.title ?? "\u00a0")}</h1>
      </header>
      {video === "missing" && <p>It may have been deleted. <a href="/">See all videos</a></p>}
      {video && video !== "missing" && (
        <>
          {video.status === "ready" && <Player videoId={videoId} durationMs={video.durationMs} />}
          {video.status === "ready" ? <StatsPanel videoId={videoId} /> : <Processing video={video} />}
        </>
      )}
    </main>
  );
}

function Player({ videoId, durationMs }: { videoId: string; durationMs: number | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  const { view, choose } = usePlayer(ref, videoId, durationMs);
  const [dismissed, setDismissed] = useState(false);

  function restart() {
    ref.current!.currentTime = 0;
    setDismissed(true);
  }

  return (
    <section aria-label="Player">
      <video ref={ref} controls playsInline />
      {view.problem && <p className="problem" role="alert">{view.problem}</p>}
      <div className="player-bar">
        {view.resumedAtMs > 0 && !dismissed && (
          <p>
            Continuing at {clock(view.resumedAtMs)}.{" "}
            <button onClick={restart}>Start from the beginning</button>
          </p>
        )}
        {view.qualities.length > 0 && (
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
      </div>
    </section>
  );
}

function StatsPanel({ videoId }: { videoId: string }) {
  const [stats, setStats] = useState<Stats>();
  useEffect(() => void getStats(videoId).then(setStats), [videoId]);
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
