/**
 * useMediaState.ts: what the <video> is doing, as React state, for our own controls.
 * The browser reports the time about four times a second, which is plenty for a bar.
 */
import { useEffect, useState, type RefObject } from "react";

export type MediaState = {
  time: number; // seconds
  duration: number;
  paused: boolean;
  started: boolean;
  waiting: boolean;
  bufferedEnd: number;
  volume: number;
  muted: boolean;
  rate: number;
};

const INITIAL: MediaState = { time: 0, duration: 0, paused: true, started: false, waiting: false, bufferedEnd: 0, volume: 1, muted: false, rate: 1 };

export function useMediaState(ref: RefObject<HTMLVideoElement | null>, knownDuration: number): MediaState {
  const fallbackDuration = Math.max(0, knownDuration);
  const [state, setState] = useState<MediaState>({ ...INITIAL, duration: fallbackDuration });
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const stop = new AbortController();
    const read = (extra: Partial<MediaState> = {}) =>
      setState((s) => {
        let bufferedEnd = 0;
        for (let i = 0; i < video.buffered.length; i++) {
          if (video.buffered.start(i) <= video.currentTime + 0.5) bufferedEnd = Math.max(bufferedEnd, video.buffered.end(i));
        }
        return {
          ...s,
          time: video.currentTime,
          duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : fallbackDuration,
          paused: video.paused,
          bufferedEnd,
          volume: video.volume,
          muted: video.muted,
          rate: video.playbackRate,
          ...extra,
        };
      });
    const on = (type: string, extra?: () => Partial<MediaState>) =>
      video.addEventListener(type, () => read(extra?.()), { signal: stop.signal });
    on("timeupdate");
    on("loadedmetadata");
    on("loadeddata");
    on("durationchange");
    on("progress");
    on("volumechange");
    on("ratechange");
    on("seeking");
    on("seeked", () => ({ waiting: false }));
    on("play", () => ({ started: true }));
    on("pause");
    on("waiting", () => ({ waiting: true }));
    on("playing", () => ({ waiting: false, started: true }));
    on("canplay", () => ({ waiting: false }));
    read();
    return () => stop.abort();
  }, [ref, knownDuration, fallbackDuration]);
  return state;
}
