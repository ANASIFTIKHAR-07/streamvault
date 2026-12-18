/**
 * state-machine.ts: which status changes are allowed (ADR 0001, D6).
 *
 * This is PURE logic: no database, no HTTP. It answers one question:
 * "is moving from X to Y ever allowed?" It's the single source of truth for
 * the video lifecycle; the API and (later) the worker both use it.
 *
 *   uploading ──► uploaded ──► processing ──► ready
 *       │            ▲             │
 *       │            │ (retry)     │
 *       └──► failed ─┘◄────────────┘
 */
import type { VideoStatus } from "../../db/schema.js";

export const VIDEO_TRANSITIONS: Readonly<Record<VideoStatus, readonly VideoStatus[]>> = {
  uploading: ["uploaded", "failed"],          // upload finished / abandoned or expired
  uploaded: ["processing"],                   // a worker claims it
  processing: ["ready", "failed", "uploaded"], // done / gave up / worker died → requeue
  ready: [],                                  // terminal: nothing moves a ready video
  failed: ["uploaded"],                       // manual retry (original still in storage)
};

export function canTransition(from: VideoStatus, to: VideoStatus): boolean {
  return VIDEO_TRANSITIONS[from].includes(to);
}
