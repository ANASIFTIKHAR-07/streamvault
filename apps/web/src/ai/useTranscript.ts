/** useTranscript.ts: the transcript's status and chapters, asked again while it's being made. */
import { useEffect, useRef, useState } from "react";
import { getTranscript, type TranscriptInfo } from "./api.js";

export function useTranscript(videoId: string, onSubtitles: () => void) {
  const [info, setInfo] = useState<TranscriptInfo>();
  const [round, setRound] = useState(0);
  const notify = useRef(onSubtitles);
  notify.current = onSubtitles;
  useEffect(() => {
    const stop = new AbortController();
    let timer: number | undefined;
    let before: string | undefined;
    const load = async () => {
      try {
        const next = await getTranscript(videoId, stop.signal);
        // Subtitles exist from the "chapters" stage on: tell the player to load them.
        const hasLines = next.status === "ready" || next.stage === "chapters";
        if (hasLines && before !== undefined && before !== "lines") notify.current();
        before = hasLines ? "lines" : next.status;
        setInfo(next);
        if (next.status === "pending" || next.status === "processing") timer = window.setTimeout(load, 4_000);
      } catch {
        if (!stop.signal.aborted) timer = window.setTimeout(load, 10_000);
      }
    };
    void load();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [videoId, round]);
  return { info, reload: () => setRound((n) => n + 1) };
}

export const hasLines = (info?: TranscriptInfo) => info?.status === "ready" || info?.stage === "chapters";
