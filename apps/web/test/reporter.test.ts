/** UNIT tests: what the player reports, with a fake clock and a fake server. */
import { describe, expect, it } from "vitest";
import { PlaybackReporter, resumeAt, type Report } from "../src/watch/reporter.js";

function setup() {
  const t = { now: 1_000_000, position: 0, fail: false };
  const got: (Report & { leaving: boolean })[] = [];
  let gate: Promise<void> | undefined;
  const reporter = new PlaybackReporter({
    now: () => t.now,
    positionMs: () => t.position,
    send: async (report, leaving) => {
      await gate;
      if (t.fail) throw new Error("offline");
      got.push({ ...report, leaving });
    },
  });
  const types = () => got.flatMap((r) => r.events.map((e) => e.type));
  return { t, got, reporter, types, hold: (p: Promise<void>) => (gate = p) };
}

describe("PlaybackReporter", () => {
  it("opening a video without watching saves nothing, so your old position survives", async () => {
    const { reporter, got } = setup();
    reporter.event("start", 300);
    await reporter.flush(true);
    expect(got).toEqual([]);
  });

  it("counts only time in which the picture moved", async () => {
    const { t, reporter, got } = setup();
    reporter.event("play");
    reporter.setMoving(true);
    t.now += 4_000;
    reporter.setMoving(false); // stalled
    t.now += 60_000;
    reporter.setMoving(true);
    t.now += 1_000;
    t.position = 5_000;
    await reporter.flush();
    expect(got[0]!.positionMs).toBe(5_000);
    expect(got[0]!.events.at(-1)).toMatchObject({ type: "watched", value: 5_000 });
    t.now += 10_000;
    await reporter.flush();
    expect(got[1]!.events).toMatchObject([{ type: "watched", value: 10_000 }]);
  });

  it("offline: keeps the events and sends them later, with the same numbers", async () => {
    const { t, reporter, got } = setup();
    reporter.event("play");
    t.fail = true;
    await reporter.flush();
    reporter.event("pause");
    t.fail = false;
    await reporter.flush();
    expect(got).toHaveLength(1);
    expect(got[0]!.events.map((e) => [e.seq, e.type])).toEqual([[1, "play"], [2, "pause"]]);
  });

  it("never sends more than the server accepts at once", async () => {
    const { reporter, got } = setup();
    for (let i = 0; i < 1_500; i++) reporter.event("seek");
    await reporter.flush();
    expect(got[0]!.events).toHaveLength(200);
    expect(got[0]!.events[0]!.seq).toBe(501); // the oldest were dropped
  });

  it("a save during a save is not lost", async () => {
    const { t, reporter, got, hold } = setup();
    let release!: () => void;
    hold(new Promise((r) => (release = r)));
    reporter.event("play");
    const first = reporter.flush();
    t.position = 9_000;
    reporter.event("seek");
    void reporter.flush();
    release();
    await first;
    expect(got.map((r) => r.positionMs)).toEqual([0, 9_000]);
  });

  it("leaving doesn't wait for a save that is still on its way", async () => {
    const { reporter, got, hold } = setup();
    hold(new Promise(() => {}));
    reporter.event("play");
    void reporter.flush();
    hold(Promise.resolve());
    await reporter.flush(true);
    expect(got).toMatchObject([{ leaving: true, events: [{ type: "play" }] }]);
  });
});

it("resumes in the middle, but not at the very start or end", () => {
  expect(resumeAt(3_000, 60_000)).toBe(0);
  expect(resumeAt(30_000, 60_000)).toBe(30_000);
  expect(resumeAt(58_000, 60_000)).toBe(0);
  expect(resumeAt(30_000, null)).toBe(30_000);
});
