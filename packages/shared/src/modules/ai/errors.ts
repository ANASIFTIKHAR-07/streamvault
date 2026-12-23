/**
 * errors.ts: what can go wrong when we ask an outside AI service, sorted by what to do.
 *
 *   busy       "too many requests" or overloaded: wait and ask again. Not our fault and
 *              not the video's, so a waiting job doesn't lose one of its attempts.
 *   permanent  a wrong key, a request it can't accept: asking again won't help.
 *   otherwise  a dropped connection, a server error: try again, a limited number of times.
 */
export class AiError extends Error {
  constructor(
    message: string,
    readonly kind: "busy" | "permanent" | "temporary",
    /** For "busy": how long the service asked us to wait. */
    readonly retryAfterMs = 60_000,
  ) {
    super(message);
  }
}

/** Turn an HTTP answer that isn't OK into an AiError. Keys never appear in the message. */
export async function errorFrom(service: string, response: Response): Promise<AiError> {
  const body = (await response.text().catch(() => "")).slice(0, 300).replace(/\s+/g, " ");
  const message = `${service} answered ${response.status}: ${body}`;
  const status = response.status;
  if (status === 429 || status === 503 || status === 529) {
    const seconds = Number(response.headers.get("retry-after"));
    return new AiError(message, "busy", seconds > 0 ? seconds * 1000 : 60_000);
  }
  // 402: no credit left. A person must act, so retrying now only burns attempts.
  if (status >= 400 && status < 500 && status !== 408) return new AiError(message, "permanent");
  return new AiError(message, "temporary");
}

/** fetch with a time limit. A connection problem becomes a temporary AiError. */
export async function fetchWithin(
  service: string,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  try {
    return await fetch(url, { ...init, signal });
  } catch (err) {
    if (init.signal?.aborted) throw init.signal.reason;
    throw new AiError(`${service}: ${err instanceof Error ? err.message : String(err)}`, "temporary");
  }
}
