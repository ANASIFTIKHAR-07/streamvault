/**
 * useUploader.ts: connects the upload engine to React.
 *
 * The engine reports dozens of changes per second. Drawing each one would waste CPU,
 * so we redraw at most 5 times a second, plus at once when the state changes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { uploadApi } from "./api.js";
import { forgetUpload, saveUpload } from "./saved.js";
import { Uploader, type Snapshot } from "./uploader.js";

const REDRAW_MS = 200;
const SPEED_WINDOW_MS = 10_000;

/** The upload is over on the server too, so there's nothing left to resume. */
const FINAL_ERRORS = new Set(["upload_closed", "upload_lost", "size_mismatch", "not_found"]);

export type UploadView = Snapshot & { bytesPerSecond: number };

export function useUploader() {
  const [view, setView] = useState<UploadView>();
  const uploader = useRef<Uploader>(undefined);

  const begin = useCallback((file: File, title: string, contentType: string, videoId?: string, spokenLanguage?: "ur" | "en") => {
    let id = videoId;
    let lastDraw = 0;
    let lastState = "";
    let lastReconnecting = false;
    let samples: { at: number; bytes: number }[] = [];

    const onChange = (s: Snapshot) => {
      const now = performance.now();
      const stateChanged = s.state !== lastState;
      if (stateChanged) {
        if (id && (s.state === "done" || FINAL_ERRORS.has(s.errorCode ?? ""))) forgetUpload(id);
      }
      // Going offline may be the last change for a while, so it must never be skipped.
      const important = stateChanged || s.reconnecting !== lastReconnecting;
      if (!important && now - lastDraw < REDRAW_MS) return;
      if (important) samples = []; // paused or offline time must not count as slow uploading
      lastDraw = now;
      lastState = s.state;
      lastReconnecting = s.reconnecting;

      // Average speed over the last 10 seconds: steady, but still reacts.
      // (No plan yet means "0 bytes" isn't real, so it would look like a huge jump.)
      if (s.totalParts > 0) samples.push({ at: now, bytes: s.sentBytes });
      samples = samples.filter((x) => now - x.at <= SPEED_WINDOW_MS);
      const first = samples[0];
      const seconds = first ? (now - first.at) / 1000 : 0;
      const bytesPerSecond =
        first && seconds > 1 ? Math.max(0, (s.sentBytes - first.bytes) / seconds) : 0;
      setView({ ...s, bytesPerSecond });
    };

    uploader.current = new Uploader({
      file,
      details: { title, filename: file.name, contentType, sizeBytes: file.size, spokenLanguage },
      videoId,
      api: uploadApi,
      onChange,
      onStarted: (newId) => {
        id = newId;
        saveUpload(newId, file);
      },
    });
    void uploader.current.start();
  }, []);

  const pause = useCallback(() => uploader.current?.pause(), []);
  const resume = useCallback(() => void uploader.current?.start(), []);
  const reset = useCallback(() => {
    uploader.current?.pause();
    uploader.current = undefined;
    setView(undefined);
  }, []);

  // Leaving the page stops the upload, so let the browser ask first.
  const busy = view?.state === "uploading" || view?.state === "finishing";
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  return { view, begin, pause, resume, reset };
}
