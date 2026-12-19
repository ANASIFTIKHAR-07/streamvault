/**
 * http.ts: how the page talks to our API. No retries here.
 *
 * Who you are travels in a cookie that the browser adds by itself. This code never sees
 * it, so there is no token here to store, or to steal.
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

const TIMEOUT_MS = 30_000;

/** Fired when the server no longer knows us, so the app can show the sign-in page. */
export const signedOut = new EventTarget();

export type CallOptions = {
  method?: "GET" | "POST" | "DELETE";
  body?: object;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Let the request finish although the page is already closed. */
  keepalive?: boolean;
};

export async function call<T = void>(path: string, options: CallOptions = {}): Promise<T> {
  const { body, signal, timeoutMs = TIMEOUT_MS, keepalive } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  let data: Record<string, unknown> | undefined;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? (body ? "POST" : "GET"),
      headers: body && { "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      keepalive,
    });
    if (res.status !== 204) data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    signal?.throwIfAborted(); // the user paused: not a network problem
    throw new TemporaryError("API unreachable", { cause: err });
  }
  if (res.ok) return data as T;
  if (res.status >= 500 || res.status === 429) throw new TemporaryError(`API ${res.status}`);
  const { error, ...details } = data ?? {};
  if (error === "not_signed_in") signedOut.dispatchEvent(new Event("change"));
  throw new PermanentError(String(error), details);
}
