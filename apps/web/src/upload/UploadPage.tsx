/**
 * UploadPage.tsx: choose a video, give it a title, watch it upload.
 * Only display and clicks; the upload itself lives in uploader.ts.
 */
import { memo, useState, type DragEvent, type FormEvent } from "react";
import { SearchAll } from "../ai/SearchAll.js";
import { ProcessingOf } from "./Processing.js";
import { VideoList } from "./VideoList.js";
import { errorText, formatBytes, formatDuration, videoType } from "./format.js";
import { findSaved, forgetUpload, listSaved, type SavedUpload } from "./saved.js";
import { useUploader, type UploadView } from "./useUploader.js";

export function UploadPage() {
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState<"ur" | "en">("ur");
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(listSaved);
  const { view, begin, pause, resume, reset } = useUploader();

  /** `expected` is set when continuing one specific unfinished upload. */
  function choose(picked: File | undefined, expected?: SavedUpload) {
    if (!picked) return;
    setProblem(undefined);
    const type = videoType(picked);
    if (!type) return setProblem(`${picked.name} isn't a video. Choose an MP4, MOV, MKV or WebM.`);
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

  function discard(upload: SavedUpload) {
    forgetUpload(upload.videoId);
    setSaved(listSaved());
  }

  return (
    <main>
      <header>
        <p className="brand">StreamVault</p>
        <h1>Upload a video</h1>
      </header>

      {!file && (
        <>
          <DropZone onFile={choose} />
          {problem && <p className="problem" role="alert">{problem}</p>}
          {saved.length > 0 && <Unfinished uploads={saved} onFile={choose} onDiscard={discard} />}
          <SearchAll />
          <VideoList />
        </>
      )}

      {file && !view && (
        <form onSubmit={submit}>
          <FileLine file={file} />
          <label>
            Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoFocus />
          </label>
          <label>
            Spoken language
            <select value={language} onChange={(e) => setLanguage(e.target.value as "ur" | "en")}>
              <option value="ur">Urdu, also mixed with English</option>
              <option value="en">English</option>
            </select>
            <span className="quiet">Used for subtitles and search. You can change it later.</span>
          </label>
          <div className="actions">
            <button className="primary">Start upload</button>
            <button type="button" onClick={startOver}>Choose another file</button>
          </div>
        </form>
      )}

      {file && view && (
        <section aria-label="Upload progress">
          <FileLine file={file} />
          <Progress view={view} totalBytes={file.size} />
          {view.state === "done" && view.videoId && <ProcessingOf videoId={view.videoId} />}
          <div className="actions">
            {view.state === "uploading" && <button onClick={pause}>Pause</button>}
            {view.state === "paused" && <button className="primary" onClick={resume}>Resume</button>}
            {(view.state === "done" || view.state === "failed") && (
              <button className="primary" onClick={startOver}>
                {view.state === "done" ? "Upload another video" : "Choose a file"}
              </button>
            )}
          </div>
        </section>
      )}
    </main>
  );
}

type OnFile = (file: File | undefined, expected?: SavedUpload) => void;

function FilePicker({ label, onFile }: { label: string; onFile: (file?: File) => void }) {
  return (
    <label className="button">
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
      <p>Drop a video here, up to 10 GB</p>
      <FilePicker label="Choose a file" onFile={onFile} />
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
      <h2>Unfinished uploads</h2>
      <p>Choose the same file again to continue where it stopped. Uploads are kept for 24 hours.</p>
      <ul>
        {uploads.map((u) => (
          <li key={u.videoId}>
            <span className="name">{u.name}</span>
            <span className="quiet">{formatBytes(u.size)}</span>
            <span className="actions">
              <FilePicker label="Continue" onFile={(f) => onFile(f, u)} />
              <button onClick={() => onDiscard(u)}>Discard</button>
            </span>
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
      <div
        className="bar"
        role="progressbar"
        aria-label="Uploaded"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div style={{ width: `${exact}%` }} />
      </div>
      <p className="status" role={view.state === "failed" ? "alert" : undefined}>
        {statusText(view, totalBytes)}
      </p>
      {view.totalParts > 0 && (
        <>
          <PartMap total={view.totalParts} stored={view.storedParts} active={view.activeParts} />
          <p className="quiet">
            {view.storedParts.size} of {view.totalParts} parts stored, {formatBytes(view.sentBytes)} of{" "}
            {formatBytes(totalBytes)}
          </p>
        </>
      )}
    </div>
  );
}

/** One square per part: what storage has, what's on its way, what's still to send. */
function PartMap({ total, stored, active }: {
  total: number;
  stored: ReadonlySet<number>;
  active: ReadonlySet<number>;
}) {
  return (
    <div className="parts" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => i + 1).map((n) => (
        <Part key={n} state={stored.has(n) ? "stored" : active.has(n) ? "active" : "todo"} />
      ))}
    </div>
  );
}

const Part = memo(({ state }: { state: string }) => <i className={state} />);
