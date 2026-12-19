/**
 * uploader.ts: the upload engine. Plain TypeScript: it knows nothing about React.
 *
 *   ready ──► uploading ──► finishing ──► done
 *               │  ▲
 *               ▼  │
 *             paused            (any active state can end in `failed`)
 *
 * THE KEY IDEA: never remember which parts arrived. Every time we (re)start, we ask
 * the server. So "resume after pause", "resume after a refresh" and "resume after a
 * crash" are all the same code path, and it can't be wrong about what's stored.
 */
import { PermanentError, StorageRefusedError, TemporaryError } from "../http.js";
import { type NewUpload, type UploadApi, type UploadPlan } from "./api.js";

export type UploadState = "ready" | "uploading" | "paused" | "finishing" | "done" | "failed";

export type Snapshot = {
  videoId?: string;
  state: UploadState;
  /** True while requests fail and we keep retrying. */
  reconnecting: boolean;
  sentBytes: number;
  totalParts: number;
  storedParts: ReadonlySet<number>;
  activeParts: ReadonlySet<number>;
  errorCode?: string;
};

export type UploaderOptions = {
  file: Blob;
  /** Used only when there is no videoId yet. */
  details: NewUpload;
  /** Continue this existing upload instead of starting a new one. */
  videoId?: string;
  api: UploadApi;
  onChange: (snapshot: Snapshot) => void;
  /** Called once the server has given us an id: save it, to survive a refresh. */
  onStarted?: (videoId: string) => void;
  /** Waits before a retry. Tests replace it to run instantly. */
  wait?: (attempt: number, signal: AbortSignal) => Promise<void>;
};

/** Enough to fill a home connection; more would just compete with each other. */
const PARALLEL_PARTS = 4;

/** A fresh URL refused this often isn't an expiry problem; retrying won't help. */
const MAX_REFUSALS = 5;

export class Uploader {
  #o: UploaderOptions;
  #videoId: string | undefined;
  #state: UploadState = "ready";
  #errorCode: string | undefined;
  #plan: UploadPlan | undefined;
  #stored = new Set<number>();
  #active = new Map<number, number>(); // part number → bytes sent so far
  #failing = new Set<symbol>(); // operations currently waiting to retry
  #run: AbortController | undefined;

  constructor(options: UploaderOptions) {
    this.#o = options;
    this.#videoId = options.videoId;
  }

  /** Start, or continue after a pause. Resolves when paused, done or failed. */
  async start(): Promise<void> {
    if (this.#state !== "ready" && this.#state !== "paused") return;
    const run = new AbortController();
    this.#run = run;
    this.#set("uploading");
    try {
      await this.#upload(run.signal);
      this.#set("done");
    } catch (err) {
      if (this.#run !== run || this.#state === "paused") return; // pause() already reported it
      run.abort(); // one part failed for good: stop the others too
      this.#active.clear();
      this.#errorCode = err instanceof PermanentError ? err.code : "unexpected";
      if (!(err instanceof PermanentError)) console.error(err);
      this.#set("failed");
    }
  }

  /** Stop now. Parts in flight are dropped and sent again on resume. */
  pause(): void {
    if (this.#state !== "uploading") return;
    this.#active.clear();
    this.#failing.clear();
    this.#set("paused");
    this.#run?.abort();
  }

  async #upload(signal: AbortSignal): Promise<void> {
    const { api, details, onStarted } = this.#o;
    if (!this.#videoId) {
      const plan = await this.#retry(signal, () => api.start(details, signal));
      this.#videoId = plan.videoId;
      onStarted?.(plan.videoId);
      signal.throwIfAborted();
    }
    const videoId = this.#videoId;

    for (;;) {
      // Ask the server what it has, then send the rest.
      const progress = await this.#retry(signal, () => api.progress(videoId, signal));
      signal.throwIfAborted();
      if (progress.status === "expired") throw new PermanentError("upload_closed");
      this.#plan = progress;
      this.#stored = new Set(progress.uploadedParts);
      if (progress.status !== "uploading") {
        // An earlier "complete" worked, but we never saw the answer.
        for (let n = 1; n <= progress.totalParts; n++) this.#stored.add(n);
        return;
      }
      this.#changed();
      await this.#sendMissing(progress, signal);

      this.#set("finishing");
      try {
        return await this.#retry(signal, () => api.complete(videoId, signal));
      } catch (err) {
        // The server disagrees about what arrived. It's right: ask again and fill the gaps.
        if (!(err instanceof PermanentError && err.code === "parts_missing")) throw err;
        this.#set("uploading");
      }
    }
  }

  async #sendMissing(plan: UploadPlan, signal: AbortSignal): Promise<void> {
    const queue: number[] = [];
    for (let n = 1; n <= plan.totalParts; n++) if (!this.#stored.has(n)) queue.push(n);

    // Each lane takes the next part from the shared queue until it's empty.
    const lane = async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
        await this.#sendPart(plan, n, signal);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_PARTS }, lane));
  }

  async #sendPart(plan: UploadPlan, partNumber: number, signal: AbortSignal): Promise<void> {
    const from = (partNumber - 1) * plan.partSizeBytes;
    // slice() copies nothing: the browser reads just these bytes from disk while sending.
    const body = this.#o.file.slice(from, from + plan.partSizeBytes);
    const report = (bytes: number) => {
      if (signal.aborted) return; // a late event from before a pause
      this.#active.set(partNumber, Math.min(bytes, body.size));
      this.#changed();
    };

    let refusals = 0;
    await this.#retry(signal, async () => {
      report(0);
      await assertReadable(body);
      // A new URL for every attempt, so an expired one fixes itself.
      const { url } = await this.#o.api.signPart(plan.videoId, partNumber, signal);
      try {
        await this.#o.api.putPart(url, body, report, signal);
      } catch (err) {
        if (err instanceof StorageRefusedError && ++refusals >= MAX_REFUSALS) {
          throw new PermanentError("storage_refused");
        }
        throw err;
      }
    });
    signal.throwIfAborted();
    this.#active.delete(partNumber);
    this.#stored.add(partNumber);
    this.#changed();
  }

  /** Keep trying for as long as the failure is temporary, waiting longer each time. */
  async #retry<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    const id = Symbol();
    const wait = this.#o.wait ?? waitBeforeRetry;
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await action();
        if (this.#failing.delete(id)) this.#changed();
        return result;
      } catch (err) {
        signal.throwIfAborted();
        if (!(err instanceof TemporaryError)) throw err;
        this.#failing.add(id);
        this.#changed();
        await wait(attempt, signal);
      }
    }
  }

  #set(state: UploadState): void {
    this.#state = state;
    this.#changed();
  }

  #changed(): void {
    this.#o.onChange(this.snapshot());
  }

  snapshot(): Snapshot {
    const { size } = this.#o.file;
    const partSize = this.#plan?.partSizeBytes ?? 0;
    let sent = 0;
    for (const n of this.#stored) sent += Math.min(partSize, size - (n - 1) * partSize);
    for (const bytes of this.#active.values()) sent += bytes;
    return {
      videoId: this.#videoId,
      state: this.#state,
      reconnecting: this.#failing.size > 0,
      sentBytes: sent,
      totalParts: this.#plan?.totalParts ?? 0,
      storedParts: new Set(this.#stored),
      activeParts: new Set(this.#active.keys()),
      errorCode: this.#errorCode,
    };
  }
}

/**
 * If the file was edited, moved or deleted, the browser can't read it any more. The
 * upload then fails exactly like a lost connection, and we'd retry forever.
 */
async function assertReadable(body: Blob): Promise<void> {
  try {
    await body.slice(0, 1).arrayBuffer();
  } catch {
    throw new PermanentError("file_changed");
  }
}

/**
 * EXPONENTIAL BACKOFF WITH JITTER: about 1s, 2s, 4s ... at most 30s.
 * Growing waits give a struggling server room to recover. The random part (jitter)
 * stops thousands of clients from all coming back in the same second.
 * If the browser notices the connection is back, we don't sit out the wait.
 */
export function backoffMs(attempt: number, random = Math.random()): number {
  const ceiling = Math.min(30_000, 1_000 * 2 ** (attempt - 1));
  return ceiling / 2 + (ceiling / 2) * random;
}

function waitBeforeRetry(attempt: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      window.removeEventListener("online", onOnline);
    };
    const onAbort = () => (stop(), reject(signal.reason));
    const onOnline = () => (stop(), resolve());
    const timer = setTimeout(onOnline, backoffMs(attempt));
    signal.addEventListener("abort", onAbort);
    window.addEventListener("online", onOnline);
  });
}
