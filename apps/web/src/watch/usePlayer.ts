/**
 * usePlayer.ts: connects hls.js, the <video> element and the reporter.
 *
 * hls.js does the adaptive part: it measures how fast each segment arrives, looks at how
 * many seconds are buffered, and picks the quality of the next segment.
 */
import Hls from "hls.js";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { getPosition, masterUrl, sendReport } from "./api.js";
import { PlaybackReporter, REPORT_MS, resumeAt } from "./reporter.js";

export const AUTO = -1;

export type PlayerView = {
  /** Lowest first. Empty when the browser plays HLS by itself (iPhone) and hides them. */
  qualities: { level: number; name: string }[];
  /** What is on screen now. */
  current?: string;
  /** What the viewer asked for: AUTO or a level. */
  chosen: number;
  resumedAtMs: number;
  problem?: string;
};

const EMPTY: PlayerView = { qualities: [], chosen: AUTO, resumedAtMs: 0 };
const RETRY_MS = 3_000;
const BUFFER_SECONDS = 30;

export function usePlayer(
  videoRef: RefObject<HTMLVideoElement | null>,
  videoId: string,
  durationMs: number | null,
) {
  const [view, setView] = useState<PlayerView>(EMPTY);
  const hlsRef = useRef<Hls>(undefined);

  useEffect(() => {
    const video = videoRef.current!;
    const stop = new AbortController();
    const { signal } = stop;
    const openedAt = performance.now();
    const reporter = new PlaybackReporter({
      send: (report, leaving) => sendReport(videoId, report, leaving),
      positionMs: () => video.currentTime * 1000,
    });
    const update = (change: Partial<PlayerView>) => setView((v) => ({ ...v, ...change }));
    setView(EMPTY);

    // ── What happens on screen → events ──
    let stalledAt: number | undefined;
    let jumping = false;
    const on = (type: keyof HTMLMediaElementEventMap, handler: () => void) =>
      video.addEventListener(type, handler, { signal });

    video.addEventListener("loadeddata", () => reporter.event("start", performance.now() - openedAt), {
      signal,
      once: true,
    });
    on("play", () => reporter.event("play"));
    on("playing", () => {
      reporter.setMoving(true);
      if (stalledAt !== undefined) reporter.event("stall", performance.now() - stalledAt);
      stalledAt = undefined;
    });
    on("waiting", () => {
      reporter.setMoving(false);
      // Waiting after a jump is normal; waiting in the middle of a scene is a stall.
      if (!video.seeking && !jumping && video.currentTime > 0) stalledAt ??= performance.now();
    });
    on("pause", () => {
      reporter.setMoving(false);
      stalledAt = undefined;
      if (!video.ended) reporter.event("pause");
      void reporter.flush();
    });
    on("ended", () => {
      reporter.event("ended");
      void reporter.flush();
    });
    let ready = false; // moving to the saved position is our jump, not the viewer's
    on("canplay", () => (ready = true));
    on("seeking", () => (jumping = true));
    on("seeked", () => {
      jumping = false;
      if (!ready) return;
      reporter.event("seek");
      void reporter.flush();
    });

    const timer = setInterval(() => !video.paused && void reporter.flush(), REPORT_MS);
    // Phones often kill a page in the background without another word, so "hidden" is
    // the last moment we can count on.
    const leave = () => void reporter.flush(true);
    document.addEventListener("visibilitychange", () => document.hidden && leave(), { signal });
    window.addEventListener("pagehide", leave, { signal });

    // ── Load the video ──
    void (async () => {
      const resumedAtMs = resumeAt(await getPosition(videoId, signal), durationMs);
      if (signal.aborted) return;
      update({ resumedAtMs });

      if (!Hls.isSupported()) {
        if (!video.canPlayType("application/vnd.apple.mpegurl")) {
          return update({ problem: "This browser can't play this video. Please try another one." });
        }
        video.src = `${masterUrl(videoId)}#t=${resumedAtMs / 1000}`;
        return;
      }

      const hls = new Hls({
        startPosition: resumedAtMs / 1000,
        capLevelToPlayerSize: true, // 1080p in a small window only costs data
        // Never more than 30s ahead. hls.js limits the buffer by SIZE, so in 240p it would
        // collect minutes, and after a slow moment you'd be stuck with all of them.
        maxBufferLength: BUFFER_SECONDS,
        maxMaxBufferLength: BUFFER_SECONDS,
        // How long a past speed counts, in seconds of DOWNLOADING (hls.js: 3 and 9). A 240p
        // segment takes 0.3s, so with 9 it needed about a minute to notice a fast connection.
        abrEwmaFastVoD: 1,
        abrEwmaSlowVoD: 3,
        backBufferLength: 60,
      });
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () =>
        update({
          problem: undefined,
          qualities: hls.levels.map((l, level) => ({ level, name: l.name ?? `${l.height}p` })),
        }),
      );
      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, { level }) => {
        const l = hls.levels[level];
        if (!l) return;
        update({ current: l.name ?? `${l.height}p` });
        reporter.event("quality", l.height);
      });
      hls.on(Hls.Events.FRAG_BUFFERED, () => update({ problem: undefined }));

      let lastRepair = -Infinity;
      hls.on(Hls.Events.ERROR, (_event, error) => {
        if (!error.fatal) return; // hls.js solves these itself
        reporter.event("error");
        if (error.type === Hls.ErrorTypes.NETWORK_ERROR) {
          update({ problem: "Connection lost. Trying again…" });
          setTimeout(() => {
            if (signal.aborted) return;
            if (hls.levels.length === 0) hls.loadSource(masterUrl(videoId));
            else hls.startLoad();
          }, RETRY_MS);
        } else if (error.type === Hls.ErrorTypes.MEDIA_ERROR && performance.now() - lastRepair > 5_000) {
          lastRepair = performance.now();
          hls.recoverMediaError();
        } else {
          hls.destroy();
          update({ problem: "This video can't be played. Reload the page to try again." });
        }
      });
      hls.loadSource(masterUrl(videoId));
      hls.attachMedia(video);
    })().catch((err: unknown) => {
      if (!signal.aborted) throw err;
    });

    return () => {
      leave();
      stop.abort();
      clearInterval(timer);
      hlsRef.current?.destroy();
      hlsRef.current = undefined;
    };
  }, [videoRef, videoId, durationMs]);

  const choose = useCallback((level: number) => {
    const hls = hlsRef.current;
    if (!hls) return;
    hls.nextLevel = level; // what's on screen plays on; the change comes with the next segment
    setView((v) => ({ ...v, chosen: level }));
  }, []);

  return { view, choose };
}
