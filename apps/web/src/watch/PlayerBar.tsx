/**
 * PlayerBar.tsx: our own controls instead of the browser's. Mainly for the timeline: it's
 * split into the video's chapters, and hovering shows the time and the chapter's name.
 *
 * Keyboard (anywhere on the page, except while typing):
 *   space / k  play or pause      ← →  5 seconds      j l  10 seconds
 *   f  full screen     c  subtitles     m  mute     0  start
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Chapter } from "../ai/api.js";
import { clock } from "../ai/api.js";
import { Captions, Expand, Gear, Pause, Play, Shrink, Volume } from "../ui/icons.js";
import type { MediaState } from "./useMediaState.js";
import { AUTO, type PlayerView } from "./usePlayer.js";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

type Props = {
  video: HTMLVideoElement | null;
  media: MediaState;
  chapters: Chapter[];
  view: PlayerView;
  choose: (level: number) => void;
  captions: boolean | null; // null: there are no subtitles (yet)
  toggleCaptions: () => void;
  fullScreen: boolean;
  toggleFullScreen: () => void;
};

export function PlayerBar(p: Props) {
  const { video, media } = p;
  const current = p.chapters.findLastIndex((c) => c.startMs <= media.time * 1000);
  const togglePlay = () => video && (video.paused ? void video.play().catch(() => {}) : video.pause());

  return (
    <div className="bar-wrap" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <Timeline video={video} media={media} chapters={p.chapters} />
      <div className="controls">
        <button onClick={togglePlay} aria-label={media.paused ? "Play (k)" : "Pause (k)"} title={media.paused ? "Play (k)" : "Pause (k)"}>
          {media.paused ? <Play /> : <Pause />}
        </button>
        <VolumeControl video={video} media={media} />
        <span className="clock">
          <b>{clock(media.time * 1000)}</b> / {clock(media.duration * 1000)}
        </span>
        {current >= 0 && <span className="chapter-name">{p.chapters[current]!.title}</span>}
        <span className="grow" />
        {p.captions !== null && (
          <button onClick={p.toggleCaptions} aria-pressed={p.captions} aria-label="Subtitles (c)" title="Subtitles (c)">
            <Captions />
          </button>
        )}
        <Settings video={video} media={media} view={p.view} choose={p.choose} />
        {document.fullscreenEnabled && (
          <button onClick={p.toggleFullScreen} aria-label={p.fullScreen ? "Exit full screen (f)" : "Full screen (f)"} title={p.fullScreen ? "Exit full screen (f)" : "Full screen (f)"}>
            {p.fullScreen ? <Shrink /> : <Expand />}
          </button>
        )}
      </div>
    </div>
  );
}

function Timeline({ video, media, chapters }: { video: HTMLVideoElement | null; media: MediaState; chapters: Chapter[] }) {
  const bar = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number>(); // 0..1
  const [drag, setDrag] = useState<number>();
  const duration = media.duration || 1;
  const shown = drag ?? media.time / duration;

  // Without chapters the timeline is one segment
  const segments = chapters.length > 0
    ? chapters.map((c, i) => ({ from: c.startMs / 1000 / duration, to: (chapters[i + 1]?.startMs ?? duration * 1000) / 1000 / duration, title: c.title }))
    : [{ from: 0, to: 1, title: "" }];
  const fractionAt = (clientX: number) => {
    const box = bar.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  };
  const seekTo = (fraction: number) => video && (video.currentTime = fraction * duration);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(fractionAt(e.clientX));
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const f = fractionAt(e.clientX);
    setHover(f);
    if (drag !== undefined) setDrag(f);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === undefined) return;
    seekTo(fractionAt(e.clientX));
    setDrag(undefined);
  };

  const hoverSegment = hover === undefined ? undefined : segments.find((s) => hover >= s.from && hover < s.to);
  return (
    <div
      className={drag !== undefined ? "timeline dragging" : "timeline"}
      ref={bar}
      role="slider"
      tabIndex={0}
      aria-label="Position in the video"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(media.time)}
      aria-valuetext={`${clock(media.time * 1000)} of ${clock(duration * 1000)}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setHover(undefined)}
    >
      <div className="track">
        {segments.map((s) => {
          const span = s.to - s.from;
          const fill = (x: number) => `${Math.min(1, Math.max(0, (x - s.from) / span)) * 100}%`;
          return (
            <div key={s.from} className={hoverSegment === s ? "chapter hovered" : "chapter"} style={{ flex: span }}>
              <div className="buffered" style={{ width: fill(media.bufferedEnd / duration) }} />
              <div className="played" style={{ width: fill(shown) }} />
            </div>
          );
        })}
        <span className="head" style={{ left: `${shown * 100}%` }} />
      </div>
      {hover !== undefined && (
        <span className="preview" style={{ left: `${Math.min(92, Math.max(8, hover * 100))}%` }}>
          <span className="time">{clock(hover * duration * 1000)}</span>
          {hoverSegment?.title && <span>{hoverSegment.title}</span>}
        </span>
      )}
    </div>
  );
}

function VolumeControl({ video, media }: { video: HTMLVideoElement | null; media: MediaState }) {
  const muted = media.muted || media.volume === 0;
  return (
    <span className="volume">
      <button onClick={() => video && (video.muted = !video.muted)} aria-label={muted ? "Unmute (m)" : "Mute (m)"} title={muted ? "Unmute (m)" : "Mute (m)"}>
        <Volume muted={muted} />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={muted ? 0 : media.volume}
        aria-label="Volume"
        onChange={(e) => {
          if (!video) return;
          video.volume = Number(e.target.value);
          video.muted = video.volume === 0;
        }}
      />
    </span>
  );
}

function Settings({ video, media, view, choose }: { video: HTMLVideoElement | null; media: MediaState; view: PlayerView; choose: (level: number) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const qualityLabel = view.chosen === AUTO ? `Auto${view.current ? ` (${view.current})` : ""}` : view.qualities.find((q) => q.level === view.chosen)?.name;
  return (
    <div className="menu" ref={box}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="true" aria-label={`Settings: quality ${qualityLabel ?? "auto"}, speed ${media.rate}×`} title="Settings">
        <Gear />
      </button>
      {open && (
        <ul className="menu-list" role="menu">
          {view.qualities.length > 0 && (
            <>
              <li className="heading">Quality</li>
              {[{ level: AUTO, name: `Auto${view.chosen === AUTO && view.current ? ` (${view.current})` : ""}` }, ...view.qualities.toReversed()].map((q) => (
                <li key={q.level}>
                  <button role="menuitemradio" aria-checked={view.chosen === q.level} onClick={() => (choose(q.level), setOpen(false))}>
                    {q.name}
                  </button>
                </li>
              ))}
            </>
          )}
          <li className="heading">Speed</li>
          {SPEEDS.map((s) => (
            <li key={s}>
              <button role="menuitemradio" aria-checked={media.rate === s} onClick={() => (video && (video.playbackRate = s), setOpen(false))}>
                {s === 1 ? "Normal" : `${s}×`}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The keyboard shortcuts, active unless someone is typing. */
export function useShortcuts(o: {
  video: HTMLVideoElement | null;
  toggleFullScreen: () => void;
  toggleCaptions: () => void;
  onActivity: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const v = o.video;
      if (!v || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable], dialog")) return;
      // A focused button already reacts to space itself
      if ((e.key === " " || e.key === "Enter") && target.closest("button, a")) return;
      const jump = (s: number) => (v.currentTime = Math.min(Math.max(0, v.currentTime + s), v.duration || Infinity));
      const actions: Record<string, () => void> = {
        " ": () => (v.paused ? void v.play().catch(() => {}) : v.pause()),
        k: () => (v.paused ? void v.play().catch(() => {}) : v.pause()),
        ArrowLeft: () => jump(-5),
        ArrowRight: () => jump(5),
        j: () => jump(-10),
        l: () => jump(10),
        f: o.toggleFullScreen,
        c: o.toggleCaptions,
        m: () => (v.muted = !v.muted),
        "0": () => (v.currentTime = 0),
      };
      const action = actions[e.key];
      if (!action) return;
      e.preventDefault();
      action();
      o.onActivity();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [o.video, o.toggleFullScreen, o.toggleCaptions, o.onActivity]);
}
