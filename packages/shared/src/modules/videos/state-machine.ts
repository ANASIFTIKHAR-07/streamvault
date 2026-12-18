/**
 * state-machine.ts: which status changes are allowed (ADR 0001, D6).
 *
 * This is PURE logic: no database, no HTTP. It answers one question:
 * "is moving from X to Y ever allowed?" It's the single source of truth for
 * the video lifecycle; the API and (later) the worker both use it.
 *
 *   uploading ──► uploaded ──► processing ──► ready
 *       │           │  ▲             │
 *       ▼           ▼  │ (retry)     ▼
 *    expired       failed ◄──────────┘
 *
 * `failed` always means "processing failed, but the original is safe in storage".
 * `expired` means "the upload never finished", so there is no file to retry.
 */
import type { VideoStatus } from "../../db/schema.js";

export const VIDEO_TRANSITIONS: Readonly<Record<VideoStatus, readonly VideoStatus[]>> = {
  uploading: ["uploaded", "expired"],         // upload finished / abandoned or rejected
  uploaded: ["processing", "failed"],         // checked and planned / unusable file
  processing: ["ready", "failed"],            // watchable / an essential quality gave up
  ready: [],                                  // terminal: nothing moves a ready video
  failed: ["uploaded"],                       // manual retry (original still in storage)
  expired: [],                                // terminal: start a new upload instead
};

export function canTransition(from: VideoStatus, to: VideoStatus): boolean {
  return VIDEO_TRANSITIONS[from].includes(to);
}
