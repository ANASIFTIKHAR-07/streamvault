/** INTEGRATION tests: progress and events against real Postgres. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testUser } from "../setup/owner.js";
import { closeClients, createVideo, pgPool, playback } from "../../src/index.js";

beforeAll(() => playback.maintainPartitions());
beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, playback_events CASCADE");
});
afterAll(closeClients);

const newVideo = async () =>
  (await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 })).id;
type Event = playback.PlaybackReport["events"][number];
const event = (seq: number, type: Event["type"], value?: number, at = Date.now()): Event =>
  ({ seq, type, at, positionMs: 1000, value });
const report = async (videoId: string, over: Partial<playback.PlaybackReport> = {}): Promise<playback.PlaybackReport> =>
  ({ viewerId: await testUser(`${randomUUID()}@test.local`), videoId, sessionId: randomUUID(), positionMs: 5000, events: [], ...over });
const countEvents = async () => (await pgPool.query("SELECT count(*)::int AS n FROM playback_events")).rows[0].n;

describe("watch progress", () => {
  it("keeps one row per viewer and video, also when saves arrive together", async () => {
    const r = await report(await newVideo());
    await Promise.all([1, 2, 3, 4, 5].map((n) => playback.record({ ...r, positionMs: n * 1000 })));
    await playback.record({ ...r, positionMs: 83_000 });
    expect(await playback.getPosition(r.viewerId, r.videoId)).toBe(83_000);
    expect((await pgPool.query("SELECT 1 FROM watch_progress")).rowCount).toBe(1);
  });

  it("keeps viewers apart and starts at 0", async () => {
    const r = await report(await newVideo());
    await playback.record(r);
    expect(await playback.getPosition(randomUUID(), r.videoId)).toBe(0);
  });

  it("saves nothing for an unknown video, and never a position past the end", async () => {
    expect(await playback.record(await report(randomUUID()))).toBe("not_found");
    const id = await newVideo();
    await pgPool.query("UPDATE videos SET duration_ms = 60000 WHERE id = $1", [id]);
    const r = await report(id, { positionMs: 999_999 });
    await playback.record(r);
    expect(await playback.getPosition(r.viewerId, id)).toBe(60_000);
  });
});

describe("events", () => {
  it("a batch sent twice is counted once", async () => {
    const r = await report(await newVideo(), { events: [event(1, "start", 400), event(2, "play")] });
    await playback.record(r);
    await playback.record(r);
    expect(await countEvents()).toBe(2);
  });

  it("survives a viewer whose clock says 1970", async () => {
    await playback.record(await report(await newVideo(), { events: [event(1, "play", undefined, 0)] }));
    const { rows } = await pgPool.query("SELECT occurred_at > now() - interval '1 minute' AS now FROM playback_events");
    expect(rows).toEqual([{ now: true }]);
  });

  it("stats: people, watch time, stalls and startup percentiles", async () => {
    const id = await newVideo();
    for (let i = 1; i <= 20; i++) {
      const events = [event(1, "start", i * 100), event(2, "watched", 10_000), event(3, "stall", 500)];
      await playback.record(await report(id, { events }));
    }
    expect(await playback.getStats(id)).toEqual({
      viewers: 20, sessions: 20, watchedMs: 200_000, stalls: 20, stalledMs: 10_000, startupP50Ms: 1050, startupP95Ms: 1905,
    });
    expect(await playback.getStats(await newVideo())).toMatchObject({ viewers: 0, watchedMs: 0, startupP50Ms: null });
  });
});

describe("monthly tables", () => {
  const month = (offset: number) => {
    const d = new Date();
    return `playback_events_${new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)).toISOString().slice(0, 7).replace("-", "_")}`;
  };

  it("exist from last month to three months ahead; many workers at once are fine", async () => {
    await Promise.all(Array.from({ length: 5 }, () => playback.maintainPartitions()));
    expect(await playback.listPartitions()).toEqual([-1, 0, 1, 2, 3].map(month));
  });

  it("an event lands in its own month, and a question about this week skips the others", async () => {
    await playback.record(await report(await newVideo(), { events: [event(1, "play")] }));
    expect((await pgPool.query(`SELECT 1 FROM ${month(0)}`)).rowCount).toBe(1);
    const { rows } = await pgPool.query("EXPLAIN SELECT * FROM playback_events WHERE occurred_at > now()");
    const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(plan).not.toContain(month(-1));
  });

  it("drops months older than a year", async () => {
    const later = new Date();
    later.setUTCMonth(later.getUTCMonth() + 14);
    await playback.maintainPartitions(later);
    expect(await playback.listPartitions()).not.toContain(month(0));
    // Put things back for the other tests
    for (const name of await playback.listPartitions()) await pgPool.query(`DROP TABLE ${name}`);
    await playback.maintainPartitions();
  });
});
