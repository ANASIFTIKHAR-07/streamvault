/**
 * api.ts: every network call the upload page makes. No retries and no state here.
 *
 * Failures are sorted into two kinds, because they need opposite reactions:
 *   TemporaryError: no connection, server restarting → try again
 *   PermanentError: the server understood and said no → stop and tell the user
 */
export class TemporaryError extends Error {}
/** Storage answered, but said no. Worth a few retries (an expired URL), not endless ones. */
export class StorageRefusedError extends TemporaryError {}
export class PermanentError extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export type UploadPlan = { videoId: string; partSizeBytes: number; totalParts: number };
export type UploadProgress = UploadPlan & { status: string; uploadedParts: number[] };
export type SignedPart = { partNumber: number; sizeBytes: number; url: string };
export type NewUpload = {
  title: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

/** The uploader only knows this interface, so tests can replace the network. */
export type UploadApi = {
  start(input: NewUpload, signal: AbortSignal): Promise<UploadPlan>;
  progress(videoId: string, signal: AbortSignal): Promise<UploadProgress>;
  signPart(videoId: string, partNumber: number, signal: AbortSignal): Promise<SignedPart>;
  putPart(
    url: string,
    body: Blob,
    onProgress: (bytes: number) => void,
    signal: AbortSignal,
  ): Promise<void>;
  complete(videoId: string, signal: AbortSignal): Promise<void>;
};

const API_TIMEOUT_MS = 30_000;
// Joining thousands of parts can take storage a while.
const COMPLETE_TIMEOUT_MS = 10 * 60_000;
// A pulled cable often gives NO error: the request just goes quiet.
const STALL_MS = 30_000;

async function call<T>(
  path: string,
  signal: AbortSignal,
  body?: object,
  timeoutMs = API_TIMEOUT_MS,
): Promise<T> {
  let res: Response;
  let data: Record<string, unknown>;
  try {
    res = await fetch(`/api${path}`, {
      method: body ? "POST" : "GET",
      headers: body && { "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    signal.throwIfAborted(); // the user paused: not a network problem
    throw new TemporaryError("API unreachable", { cause: err });
  }
  if (res.ok) return data as T;
  if (res.status >= 500 || res.status === 429) throw new TemporaryError(`API ${res.status}`);
  const { error, ...details } = data;
  throw new PermanentError(String(error), details);
}

export type VideoStatus = {
  videoId: string;
  title: string;
  durationMs: number | null;
  status: string;
  failureReason: string | null;
  renditions: {
    quality: string;
    status: "pending" | "processing" | "ready" | "failed";
    progressPercent: number;
  }[];
};

export type VideoSummary = { videoId: string; title: string; status: string };

export const listVideos = async (signal: AbortSignal) =>
  (await call<{ videos: VideoSummary[] }>("/videos", signal)).videos;

export const getVideoStatus = (videoId: string, signal: AbortSignal) =>
  call<VideoStatus>(`/videos/${videoId}`, signal);

export const uploadApi: UploadApi = {
  start: (input, signal) => call("/uploads", signal, input),
  progress: (videoId, signal) => call(`/uploads/${videoId}`, signal),

  async signPart(videoId, partNumber, signal) {
    const { parts } = await call<{ parts: SignedPart[] }>(`/uploads/${videoId}/part-urls`, signal, {
      partNumbers: [partNumber],
    });
    return parts[0]!;
  },

  async complete(videoId, signal) {
    await call(`/uploads/${videoId}/complete`, signal, {}, COMPLETE_TIMEOUT_MS);
  },

  /** XMLHttpRequest, because fetch can't report upload progress. */
  putPart(url, body, onProgress, signal) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const xhr = new XMLHttpRequest();
      let stall: number | undefined;
      const onAbort = () => xhr.abort();
      const alive = () => {
        clearTimeout(stall);
        stall = window.setTimeout(() => {
          finish(() => reject(new TemporaryError("storage went quiet")));
          xhr.abort();
        }, STALL_MS);
      };
      const finish = (settle: () => void) => {
        clearTimeout(stall);
        signal.removeEventListener("abort", onAbort);
        settle(); // a promise settles only once, so later calls do nothing
      };

      xhr.upload.onprogress = (e) => {
        alive();
        onProgress(e.loaded);
      };
      xhr.onload = () =>
        finish(() =>
          xhr.status === 200
            ? resolve()
            : // 403 usually means the URL expired (laptop slept). The retry signs a new one.
              reject(
                xhr.status >= 500
                  ? new TemporaryError(`storage ${xhr.status}`)
                  : new StorageRefusedError(`storage ${xhr.status}`),
              ),
        );
      xhr.onerror = () => finish(() => reject(new TemporaryError("storage unreachable")));
      xhr.onabort = () => finish(() => reject(signal.reason));

      signal.addEventListener("abort", onAbort);
      xhr.open("PUT", url);
      xhr.send(body);
      alive();
    });
  },
};
