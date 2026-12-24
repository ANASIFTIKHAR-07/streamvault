/**
 * UploadDialog.tsx: choose a video, give it a title, watch it upload.
 *
 * The dialog stays mounted when it's closed, so closing it doesn't stop the upload: the
 * library's button shows the progress and opens it again. The upload itself lives in
 * upload/uploader.ts; this is only display and clicks.
 */
import { memo, useEffect, useImperativeHandle, useRef, useState, type DragEvent, type FormEvent, type Ref } from "react";
import { ProcessingOf } from "../upload/Processing.js";
import { errorText, formatBytes, formatDuration, videoType } from "../upload/format.js";
import { findSaved, forgetUpload, listSaved, type SavedUpload } from "../upload/saved.js";
import { useUploader, type UploadView } from "../upload/useUploader.js";
import { Close } from "../ui/icons.js";

export type UploadDialogHandle = { open: () => void };

export function UploadDialog({ ref, onProgressLabel, onUploaded }: {
  ref: Ref<UploadDialogHandle>;
  onProgressLabel: (label: string | undefined) => void;
  onUploaded: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState<"ur" | "en">("ur");
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(listSaved);
  const { view, begin, pause, resume, reset } = useUploader();

  useImperativeHandle(ref, () => ({ open: () => dialog.current?.showModal() }), []);

  // The library's button tells how far it is while the dialog is closed
  const percent = view && file ? Math.floor((view.sentBytes / file.size) * 100) : 0;
  useEffect(() => {
    if (!view) return onProgressLabel(undefined);
    if (view.state === "uploading") onProgressLabel(`Uploading ${percent}%`);
    else if (view.state === "paused") onProgressLabel(`Paused at ${percent}%`);
    else if (view.state === "finishing") onProgressLabel("Finishing upload…");
    else onProgressLabel(undefined);
  }, [view?.state, percent, onProgressLabel, view]);
  useEffect(() => {
    if (view?.state === "done") onUploaded();
  }, [view?.state, onUploaded]);

  function choose(picked: File | undefined, expected?: SavedUpload) {
    if (!picked) return;
    setProblem(undefined);
    const type = videoType(picked);
    if (!type) return setProblem(`${picked.name} isn't a video. Choose an MP4, MOV, MKV or WebM file.`);
    if (picked.size === 0) return setProblem(`${picked.name} is empty.`);
    const match = findSaved(picked);
    if (expected && match?.videoId !== expected.videoId) {
      return setProblem(`That isn't the same file. Choose the original ${expected.name}.`);
    }
    setFile(picked);
    if (match) begin(picked, "", type, match.videoId); // known file: continue right away
    else setTitle(picked.name.replace(/\.[^.]+$/, ""));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (file && title.trim()) begin(file, title.trim(), videoType(file)!, undefined, language);
  }

  function startOver() {
    reset();
    setFile(undefined);
    setProblem(undefined);
    setSaved(listSaved());
  }

  return (
    <dialog className="sheet" ref={dialog} aria-labelledby="upload-title" onClick={(e) => e.target === dialog.current && dialog.current.close()}>
      <div className="sheet-head">
        <h2 id="upload-title">Upload a video</h2>
        <button className="icon-button plain" onClick={() => dialog.current?.close()} aria-label="Close">
          <Close />
        </button>
      </div>
      <div className="sheet-body">
        {!file && (
          <>
            <DropZone onFile={choose} />
            {problem && <p className="problem" role="alert">{problem}</p>}
            {saved.length > 0 && (
              <Unfinished uploads={saved} onFile={choose} onDiscard={(u) => (forgetUpload(u.videoId), setSaved(listSaved()))} />
            )}
          </>
        )}

        {file && !view && (
          <form className="stack" onSubmit={submit}>
            <FileLine file={file} />
            <label className="field">
              Title
              <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoFocus />
            </label>
            <label className="field">
              Spoken language
              <select value={language} onChange={(e) => setLanguage(e.target.value as "ur" | "en")}>
                <option value="ur">Urdu, also mixed with English</option>
                <option value="en">English</option>
              </select>
              <span className="quiet">Used for subtitles and search. You can change it later.</span>
            </label>
            <div className="actions">
              <button className="primary">Start upload</button>
              <button type="button" className="plain" onClick={startOver}>Choose another file</button>
            </div>
          </form>
        )}

        {file && view && (
          <section aria-label="Upload progress" className="stack" style={{ display: "grid", gap: "1.25rem" }}>
            <FileLine file={file} />
            <Progress view={view} totalBytes={file.size} />
            {view.state === "done" && view.videoId && <ProcessingOf videoId={view.videoId} />}
            <div className="actions">
              {view.state === "uploading" && <button onClick={pause}>Pause</button>}
              {view.state === "paused" && <button className="primary" onClick={resume}>Resume</button>}
              {(view.state === "uploading" || view.state === "finishing") && (
                <span className="quiet">You can close this window. The upload continues while this page is open.</span>
              )}
              {(view.state === "done" || view.state === "failed") && (
                <button className={view.state === "done" ? "" : "primary"} onClick={startOver}>
                  {view.state === "done" ? "Upload another video" : "Choose a file"}
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </dialog>
  );
}

type OnFile = (file: File | undefined, expected?: SavedUpload) => void;

function FilePicker({ label, onFile, primary }: { label: string; onFile: (file?: File) => void; primary?: boolean }) {
  return (
    <label className={primary ? "button primary" : "button"}>
      {label}
      <input
        type="file"
        accept="video/*,.mkv"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = ""; // so choosing the same file again still counts as a change
        }}
      />
    </label>
  );
}

function DropZone({ onFile }: { onFile: OnFile }) {
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    onFile(e.dataTransfer.files[0]);
  };
  return (
    <div
      className={over ? "drop over" : "drop"}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <p>Drop a video here</p>
      <FilePicker label="Choose a file" onFile={onFile} primary />
      <p className="quiet">MP4, MOV, MKV or WebM, up to 10 GB. A dropped connection doesn't lose your progress.</p>
    </div>
  );
}

function Unfinished({ uploads, onFile, onDiscard }: {
  uploads: SavedUpload[];
  onFile: OnFile;
  onDiscard: (upload: SavedUpload) => void;
}) {
  return (
    <section className="unfinished">
      <h3>Unfinished uploads</h3>
      <p className="quiet">Choose the same file again to continue where it stopped. Unfinished uploads are kept for 24 hours.</p>
      <ul>
        {uploads.map((u) => (
          <li key={u.videoId}>
            <span className="name">{u.name}</span>
            <span className="quiet">{formatBytes(u.size)}</span>
            <FilePicker label="Continue" onFile={(f) => onFile(f, u)} />
            <button className="plain" onClick={() => onDiscard(u)}>Discard</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function FileLine({ file }: { file: File }) {
  return (
    <p className="file">
      <span className="name">{file.name}</span>
      <span className="quiet">{formatBytes(file.size)}</span>
    </p>
  );
}

function statusText(view: UploadView, totalBytes: number): string {
  switch (view.state) {
    case "uploading": {
      if (view.reconnecting) return "Connection lost. Retrying; nothing uploaded so far is lost.";
      if (view.totalParts === 0) return "Starting…";
      if (view.bytesPerSecond < 1) return "Uploading…";
      const left = (totalBytes - view.sentBytes) / view.bytesPerSecond;
      return `Uploading at ${formatBytes(view.bytesPerSecond)}/s, ${formatDuration(left)} left`;
    }
    case "paused":
      return "Paused. Resume within 24 hours to keep your progress.";
    case "finishing":
      return view.reconnecting ? "Connection lost. Retrying the last step." : "Joining the parts…";
    case "done":
      return "Uploaded. Your video is safely stored.";
    case "failed":
      return errorText(view.errorCode);
    default:
      return "";
  }
}

function Progress({ view, totalBytes }: { view: UploadView; totalBytes: number }) {
  const exact = (view.sentBytes / totalBytes) * 100;
  const percent = Math.floor(exact); // never show 100% before it's true
  const tone = view.reconnecting ? "waiting" : view.state;
  return (
    <div className={`progress ${tone}`}>
      <p className="percent">{percent}%</p>
      <div className="bar" role="progressbar" aria-label="Uploaded" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div style={{ width: `${exact}%` }} />
      </div>
      <p className="status" role={view.state === "failed" ? "alert" : undefined}>{statusText(view, totalBytes)}</p>
      {view.totalParts > 0 && (
        <>
          <PartMap total={view.totalParts} stored={view.storedParts} active={view.activeParts} />
          <p className="quiet">
            {view.storedParts.size} of {view.totalParts} parts stored, {formatBytes(view.sentBytes)} of {formatBytes(totalBytes)}
          </p>
        </>
      )}
    </div>
  );
}

/** One square per part: what storage has, what's on its way, what's still to send. */
function PartMap({ total, stored, active }: { total: number; stored: ReadonlySet<number>; active: ReadonlySet<number> }) {
  return (
    <div className="parts" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => i + 1).map((n) => (
        <Part key={n} state={stored.has(n) ? "stored" : active.has(n) ? "active" : "todo"} />
      ))}
    </div>
  );
}

const Part = memo(({ state }: { state: string }) => <i className={state} />);
