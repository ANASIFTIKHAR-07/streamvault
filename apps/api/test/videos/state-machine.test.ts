/**
 * UNIT tests: pure logic, no database. Fast, and they pin down the exact lifecycle.
 */
import { describe, expect, it } from "vitest";
import { VIDEO_STATUSES, type VideoStatus } from "../../src/db/schema.js";
import { canTransition } from "../../src/modules/videos/state-machine.js";

// The complete list of allowed moves, written out independently of the
// implementation. If someone edits VIDEO_TRANSITIONS by mistake, this fails.
const ALLOWED = new Set([
  "uploading->uploaded",
  "uploading->expired",
  "uploaded->processing",
  "processing->ready",
  "processing->failed",
  "processing->uploaded",
  "failed->uploaded",
]);

describe("video state machine", () => {
  // Check EVERY possible pair (6 × 6 = 36), not just a few examples.
  const pairs = VIDEO_STATUSES.flatMap((from) => VIDEO_STATUSES.map((to) => [from, to] as const));

  it.each(pairs)("%s → %s", (from: VideoStatus, to: VideoStatus) => {
    expect(canTransition(from, to)).toBe(ALLOWED.has(`${from}->${to}`));
  });

  it.each(["ready", "expired"] as const)("treats %s as terminal", (status) => {
    expect(VIDEO_STATUSES.some((to) => canTransition(status, to))).toBe(false);
  });

  it("never allows staying in the same status", () => {
    for (const status of VIDEO_STATUSES) {
      expect(canTransition(status, status)).toBe(false);
    }
  });
});
