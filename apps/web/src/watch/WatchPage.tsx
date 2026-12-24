/**
 * WatchPage.tsx: the player with our own controls, and beside it chapters, the transcript
 * and questions. Under it, for the owner: sharing, statistics, unusual viewing, subtitles.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { displayName, type Account } from "../account/api.js";
import { clock, subtitlesUrl, type Chapter } from "../ai/api.js";
import { SidePanel } from "../ai/SidePanel.js";
import { hasLines, useTranscript } from "../ai/useTranscript.js";
import { Processing, useVideoStatus } from "../upload/Processing.js";
import { Play } from "../ui/icons.js";
import { Insights } from "./Insights.js";
import { PlayerBar, useShortcuts } from "./PlayerBar.js";
import { useMediaState } from "./useMediaState.js";
import { usePlayer } from "./usePlayer.js";
import { Watermark } from "./Watermark.js";

// A search result or citation links to /watch/<id>?t=<seconds>
const startAt = Number(new URLSearchParams(location.search).get("t"));
const START_AT_MS = Number.isFinite(startAt) && startAt > 0 ? startAt * 1000 : undefined;

export default function WatchPage({ videoId, account }: { videoId: string; account: Account }) {
  const video = useVideoStatus(videoId);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Changes when subtitles appear, so the browser loads the new file.
  const [subtitlesVersion, setSubtitlesVersion] = useState(0);
  const onSubtitles = useCallback(() => setSubtitlesVersion((n) => n + 1), []);
  const { info, reload } = useTranscript(videoId, onSubtitles);
  const ready = video && video !== "missing" && video.status === "ready";
  // -1 until the player exists, so the hook starts listening the moment it appears
  const media = useMediaState(videoRef, ready ? (video.durationMs ?? 0) / 1000 : -1);

  const seek = useCallback((ms: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = ms / 1000;
    void v.play().catch(() => {}); // the browser may require a click first
    if (v.getBoundingClientRect().top < 0) v.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    if (video && video !== "missing") document.title = `${video.title}: StreamVault`;
  }, [video]);

  if (video === "missing") {
    return (
      <div className="center-message">
        <h1>This video isn't available</h1>
        <p className="quiet">It doesn't exist, or {displayName(account)} doesn't have access. Ask the owner to give you access.</p>
        <div className="actions" style={{ justifyContent: "center" }}>
          <a className="button primary" href="/">Go to your library</a>
        </div>
      </div>
    );
  }
  if (!video) return <p className="status-line"><span className="spinner" /> Loading…</p>;

  return (
    <div className="watch">
      <div className="player-area">
        {ready ? (
          <Player
            videoId={videoId}
            durationMs={video.durationMs}
            account={account}
            videoRef={videoRef}
            media={media}
            chapters={info?.chapters ?? []}
            subtitles={hasLines(info) ? subtitlesVersion : null}
          />
        ) : (
          <div className="panel" style={{ padding: "1.25rem" }}>
            <Processing video={video} />
          </div>
        )}
      </div>
      <div className="info">
        <h1>{video.title}</h1>
        <p className="quiet">
          {video.role === "owner" ? "Your video" : video.showcase ? "Demo video" : "Shared with you"}
          {video.durationMs !== null ? `, ${clock(video.durationMs)} long` : ""}
        </p>
      </div>
      {ready && <SidePanel videoId={videoId} info={info} timeMs={media.time * 1000} seek={seek} subtitlesVersion={subtitlesVersion} />}
      {video.role === "owner" && (
        <Insights videoId={videoId} ready={!!ready} transcript={info} onTranscriptChange={reload} />
      )}
    </div>
  );
}

const BLOCKED: Record<string, string> = {
  other_device: "Your account is playing on another device.",
  not_found: "You no longer have access to this video.",
};
const IDLE_MS = 2_500;

function Player({ videoId, durationMs, account, videoRef: ref, media, chapters, subtitles }: {
  videoId: string;
  durationMs: number | null;
  account: Account;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  media: ReturnType<typeof useMediaState>;
  chapters: Chapter[];
  subtitles: number | null; // version of the subtitles file; null when there are none yet
}) {
  const stage = useRef<HTMLDivElement>(null);
  const { view, choose, retry } = usePlayer(ref, videoId, durationMs, START_AT_MS);
  const [dismissed, setDismissed] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [fullScreen, setFullScreen] = useState(false);
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number>(undefined);

  // The bar hides while playing and the mouse rests, and comes back on any movement.
  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => () => clearTimeout(idleTimer.current), []);

  // The whole stage goes full screen, not just the <video>: otherwise the watermark and
  // our controls would stay behind.
  const toggleFullScreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.current?.requestFullscreen();
  }, []);
  useEffect(() => {
    const onChange = () => setFullScreen(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleCaptions = useCallback(() => setCaptions((c) => !c), []);
  useEffect(() => {
    const track = ref.current?.textTracks[0];
    if (track) track.mode = captions ? "showing" : "hidden";
  }, [captions, subtitles, ref]);

  useShortcuts({ video: ref.current, toggleFullScreen, toggleCaptions, onActivity: wake });

  const togglePlay = () => {
    const v = ref.current;
    if (v) v.paused ? void v.play().catch(() => {}) : v.pause();
  };

  return (
    <section aria-label="Player">
      <div className="screen-frame">
        <div
          className={idle && !media.paused ? "stage idle" : "stage"}
          ref={stage}
          onPointerMove={wake}
          onPointerDown={wake}
        >
          <video ref={ref} playsInline disablePictureInPicture onClick={togglePlay} onDoubleClick={toggleFullScreen}>
            {subtitles !== null && (
              <track key={subtitles} kind="subtitles" label="Subtitles" src={`${subtitlesUrl(videoId)}?v=${subtitles}`} default />
            )}
          </video>
          <Watermark text={`${displayName(account)}  ${account.id.slice(0, 8)}`} />
          {!media.started && !view.blocked && (
            <button className="big-play" onClick={togglePlay} aria-label="Play">
              <Play size={30} />
            </button>
          )}
          {media.waiting && media.started && !media.paused && (
            <span className="spinner" style={{ position: "absolute", left: "50%", top: "50%", width: "2.5rem", height: "2.5rem", margin: "-1.25rem", zIndex: 3 }} />
          )}
          {!view.blocked && (
            <PlayerBar
              video={ref.current}
              media={media}
              chapters={chapters}
              view={view}
              choose={choose}
              captions={subtitles === null ? null : captions}
              toggleCaptions={toggleCaptions}
              fullScreen={fullScreen}
              toggleFullScreen={toggleFullScreen}
            />
          )}
          {view.blocked && (
            <div className="stage-overlay" role="alert">
              <p>{BLOCKED[view.blocked] ?? "This video can't be played right now."}</p>
              {view.blocked === "other_device" && (
                <div className="actions" style={{ justifyContent: "center" }}>
                  <button className="primary" onClick={() => retry(true)}>Watch here instead</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {(view.problem || (view.resumedAtMs > 0 && !dismissed && !view.blocked)) && (
        <div className="notice" style={{ marginTop: "0.75rem" }}>
          {view.problem && <span className="problem" role="alert">{view.problem}</span>}
          {view.resumedAtMs > 0 && !dismissed && !view.blocked && (
            <>
              <span>Continuing where you left off, at {clock(view.resumedAtMs)}.</span>
              <button className="plain" onClick={() => ((ref.current!.currentTime = 0), setDismissed(true))}>
                Start from the beginning
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
