/**
 * reporter.ts: tells the server where the viewer is and what happened.
 * Plain TypeScript, no React and no <video>, so it can be tested on its own.
 *
 * Position and events travel together: every 10 seconds while playing, and at once when
 * the viewer pauses, jumps or leaves. 1,000 viewers then mean 100 requests per second
 * instead of 1,000.
 */
export type EventType =
  | "start" | "play" | "pause" | "seek" | "quality" | "stall" | "watched" | "ended" | "error";

export type PlaybackEvent = {
  seq: number;
  type: EventType;
  at: number;
  positionMs: number;
  value?: number;
};
export type Report = { sessionId: string; positionMs: number; events: PlaybackEvent[] };

export type ReporterOptions = {
  /** Must reject when the server didn't get it. `leaving`: the page is about to close. */
  send: (report: Report, leaving: boolean) => Promise<void>;
  positionMs: () => number;
  now?: () => number;
};

export const REPORT_MS = 10_000;
const MAX_BATCH = 200; // the server's limit
const MAX_WAITING = 1_000; // hours offline shouldn't fill the memory

export class PlaybackReporter {
  #o: ReporterOptions;
  #now: () => number;
  #sessionId = crypto.randomUUID();
  #seq = 0;
  #waiting: PlaybackEvent[] = [];
  #sending = false;
  #again = false;
  #playingSince: number | undefined;
  #watchedMs = 0;
  /** Opening a video must not overwrite where you were; only watching may. */
  #touched = false;

  constructor(options: ReporterOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
  }

  event(type: EventType, value?: number): void {
    const positionMs = Math.round(this.#o.positionMs());
    const event = { seq: ++this.#seq, type, at: this.#now(), positionMs };
    this.#waiting.push(value === undefined ? event : { ...event, value: Math.round(value) });
    this.#waiting.splice(0, this.#waiting.length - MAX_WAITING);
    if (type === "play" || type === "seek") this.#touched = true;
  }

  /** Is the picture really moving? Waiting for data doesn't count as watching. */
  setMoving(moving: boolean): void {
    const now = this.#now();
    if (this.#playingSince !== undefined) this.#watchedMs += now - this.#playingSince;
    this.#playingSince = moving ? now : undefined;
  }

  /** Send what we have. Resolves when done; failures are kept for the next time. */
  async flush(leaving = false): Promise<void> {
    if (!this.#touched) return;
    if (this.#sending && !leaving) {
      this.#again = true; // the newest position must not get lost
      return;
    }
    this.setMoving(this.#playingSince !== undefined); // count up to this moment
    if (this.#watchedMs > 0) {
      this.event("watched", this.#watchedMs);
      this.#watchedMs = 0;
    }
    const events = this.#waiting.slice(0, MAX_BATCH);
    const report = {
      sessionId: this.#sessionId,
      positionMs: Math.round(this.#o.positionMs()),
      events,
    };
    this.#sending = true;
    try {
      await this.#o.send(report, leaving);
      // Removed only now. If the answer got lost we send them again, and the server
      // recognises them by session and number.
      const sent = new Set(events.map((e) => e.seq));
      this.#waiting = this.#waiting.filter((e) => !sent.has(e.seq));
    } catch {
      // Statistics must never disturb the viewer: no message, just try again later.
    } finally {
      this.#sending = false;
    }
    if (this.#again) {
      this.#again = false;
      await this.flush();
    }
  }
}

/** Where to begin: where you stopped, or the start if you had (almost) nothing or everything. */
export function resumeAt(positionMs: number, durationMs: number | null): number {
  if (positionMs < 5_000) return 0;
  if (durationMs && positionMs > durationMs * 0.95) return 0;
  return positionMs;
}
