/**
 * usePlayer.ts: connects hls.js, the <video> element and the reporter.
 *
 * Before anything plays, we ask the server for a ticket. It may say no at any moment:
 * access taken away, or another device took over. Then everything stops and `blocked`
 * says why.
 *
 * hls.js does the adaptive part: it measures how fast each segment arrives, looks at how
 * many seconds are buffered, and picks the quality of the next segment.
 */
import Hls from "hls.js";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { PermanentError, TemporaryError } from "../http.js";
import { getPosition, masterUrl, openPlayback, sendReport } from "./api.js";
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
  /** Why the server doesn't let us play: "other_device", "not_found" (no access), ... */
  blocked?: string;
};

const EMPTY: PlayerView = { qualities: [], chosen: AUTO, resumedAtMs: 0 };
const RETRY_MS = 3_000;
const TOO_MANY_MS = 10_000;
const BUFFER_SECONDS = 30;
/** A ticket lasts 5 minutes. After a long pause, get a new one before playing on. */
const TICKET_FRESH_MS = 4 * 60_000;

export function usePlayer(
  videoRef: RefObject<HTMLVideoElement | null>,
  videoId: string,
  durationMs: number | null,
  /** From a search result or a citation (?t=...): start there instead of where you left off. */
  startAtMs?: number,
) {
  const [view, setView] = useState<PlayerView>(EMPTY);
  const hlsRef = useRef<Hls>(undefined);
  const [attempt, setAttempt] = useState({ number: 0, takeOver: false });

  useEffect(() => {
    const video = videoRef.current!;
    const stop = new AbortController();
    const { signal } = stop;
    const openedAt = performance.now();
    const reporter = new PlaybackReporter({
      send: async (report, leaving) => {
        if (blocked) return;
        try {
          await sendReport(videoId, report, leaving);
          ticketAt = performance.now(); // every report renews the ticket
        } catch (err) {
          if (err instanceof PermanentError) block(err.code);
          throw err;
        }
      },
      positionMs: () => video.currentTime * 1000,
    });
    const update = (change: Partial<PlayerView>) => setView((v) => ({ ...v, ...change }));
    setView(EMPTY);

    // ── Permission ──
    let blocked = false;
    let ticketAt = 0;
    const block = (reason: string) => {
      if (blocked || signal.aborted) return;
      blocked = true;
      video.pause();
      hlsRef.current?.destroy(); // also throws away what's buffered
      hlsRef.current = undefined;
      update({ blocked: reason });
    };
    /** False if we may not play (then `blocked` is set). Throws if there's no connection. */
    const getTicket = async (takeOver = false): Promise<boolean> => {
      try {
        await openPlayback(videoId, takeOver, signal);
        ticketAt = performance.now();
        return true;
      } catch (err) {
        if (!(err instanceof PermanentError)) throw err;
        block(err.code);
        return false;
      }
    };

    // ── What happens on screen → events ──
    let stalledAt: number | undefined;
    let jumping = false;
    const on = (type: keyof HTMLMediaElementEventMap, handler: () => void) =>
      video.addEventListener(type, handler, { signal });

    video.addEventListener("loadeddata", () => reporter.event("start", performance.now() - openedAt), {
      signal,
      once: true,
    });
    on("play", () => {
      reporter.event("play");
      if (performance.now() - ticketAt > TICKET_FRESH_MS) void getTicket().catch(() => {});
    });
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
      for (let first = true; ; first = false) {
        try {
          if (!(await getTicket(attempt.takeOver && first))) return;
          break;
        } catch (err) {
          if (!(err instanceof TemporaryError)) throw err;
          update({ problem: "Connection lost. Trying again…" });
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          signal.throwIfAborted();
        }
      }
      const startMs = startAtMs ?? resumeAt(await getPosition(videoId, signal), durationMs);
      if (signal.aborted) return;
      update({ resumedAtMs: startAtMs === undefined ? startMs : 0 });

      if (!Hls.isSupported()) {
        if (!video.canPlayType("application/vnd.apple.mpegurl")) {
          return update({ problem: "This browser can't play this video. Please try another one." });
        }
        video.src = `${masterUrl(videoId)}#t=${startMs / 1000}`;
        return;
      }

      const hls = new Hls({
        startPosition: startMs / 1000,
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

      /**
       * Loading stopped. Was it the connection, or did our server say no? A "no" (an
       * expired ticket, another device) isn't solved by repeating the request, only by
       * asking for a new ticket. The answer also tells us if we must stop.
       */
      let recovering = false;
      let recoveredAt = -Infinity;
      const recover = async (status: number) => {
        if (recovering) return;
        recovering = true;
        hls.stopLoad();
        const tooMany = status === 429;
        const refused = status >= 400 && status < 500 && !tooMany;
        // Once at once; if that didn't help, not faster than any other retry.
        const now = refused && performance.now() - recoveredAt > 10_000;
        if (tooMany) update({ problem: "Too many requests. Waiting a moment…" });
        else if (!now) update({ problem: "Connection lost. Trying again…" });
        await new Promise((r) => setTimeout(r, tooMany ? TOO_MANY_MS : now ? 0 : RETRY_MS));
        recoveredAt = performance.now();
        const allowed = signal.aborted || blocked ? false : refused ? await getTicket().catch(() => true) : true;
        recovering = false;
        if (!allowed || signal.aborted) return;
        if (hls.levels.length === 0) hls.loadSource(masterUrl(videoId));
        else hls.startLoad();
      };

      let lastRepair = -Infinity;
      hls.on(Hls.Events.ERROR, (_event, error) => {
        const status = error.response?.code ?? 0;
        // Segments come from storage, everything else from our API.
        const refusedByUs =
          status >= 400 && status < 500 && error.details !== Hls.ErrorDetails.FRAG_LOAD_ERROR;
        if (!error.fatal && !refusedByUs) return; // hls.js solves these itself
        if (!refusedByUs) reporter.event("error");
        if (error.type === Hls.ErrorTypes.NETWORK_ERROR) {
          void recover(status);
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
  }, [videoRef, videoId, durationMs, startAtMs, attempt]);

  const choose = useCallback((level: number) => {
    const hls = hlsRef.current;
    if (!hls) return;
    hls.nextLevel = level; // what's on screen plays on; the change comes with the next segment
    setView((v) => ({ ...v, chosen: level }));
  }, []);

  /** Start again; with `takeOver`, as the account's only device. */
  const retry = useCallback(
    (takeOver: boolean) => setAttempt((a) => ({ number: a.number + 1, takeOver })),
    [],
  );

  return { view, choose, retry };
}
