/**
 * INTEGRATION tests: the processing rules against real Postgres. No FFmpeg here: these
 * prove the bookkeeping is right however many workers fight over the same rows.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { testUser } from "../setup/owner.js";
import { closeClients, createVideo, db, getVideo, outbox, pgPool, processing, transitionStatus } from "../../src/index.js";

const policy = { maxAttempts: 3, baseDelayMs: 1000 };
const HD = { durationMs: 60_000, width: 1920, height: 1080 };
const output = { sizeBytes: 10, peakBps: 2, averageBps: 1, codecs: "avc1" };
const temporary = { permanent: false, message: "disk full" };

beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
});
afterAll(closeClients);

async function uploadedVideo() {
  const video = await createVideo({ ownerId: await testUser(), title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  await transitionStatus(video.id, "uploading", "uploaded");
  return video.id;
}
async function plannedVideo(source = HD) {
  const id = await uploadedVideo();
  expect(await processing.startProcessing(id, source)).toBe(true);
  return id;
}
async function rendition(videoId: string, quality: string) {
  return (await processing.listRenditions(videoId)).find((r) => r.quality === quality)!;
}
async function claim(videoId: string, quality: string) {
  return (await processing.claimRendition((await rendition(videoId, quality)).id))!;
}
const status = async (id: string) => (await getVideo(id))!.status;
const events = async (topic: string) =>
  (await pgPool.query("SELECT subject_id, available_at > now() AS delayed, published_at FROM outbox_events WHERE topic = $1 ORDER BY id", [topic])).rows;
const goSilent = (renditionId: string) =>
  pgPool.query("UPDATE renditions SET heartbeat_at = now() - interval '2 minutes' WHERE id = $1", [renditionId]);

describe("the plan", () => {
  it("creates the rows and the jobs together, essential qualities first", async () => {
    const id = await plannedVideo();
    expect(await status(id)).toBe("processing");
    const rows = await processing.listRenditions(id);
    expect(rows.map((r) => r.quality)).toEqual(["480p", "720p", "240p", "1080p"]);
    expect((await events("transcode")).map((e) => e.subject_id)).toEqual(rows.map((r) => r.id));
  });

  it("10 duplicate messages at once create one plan", async () => {
    const id = await uploadedVideo();
    const results = await Promise.all(Array.from({ length: 10 }, () => processing.startProcessing(id, HD)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await processing.listRenditions(id)).toHaveLength(4);
    expect(await events("transcode")).toHaveLength(4);
  });

  it("if anything fails, nothing is saved", async () => {
    const id = await uploadedVideo();
    await expect(processing.startProcessing(id, { ...HD, durationMs: 1.5 })).rejects.toThrow();
    expect(await status(id)).toBe("uploaded");
    expect(await events("transcode")).toHaveLength(0);
  });
});

describe("claims", () => {
  it("10 workers ask for the same rendition, exactly one gets it", async () => {
    const { id } = await rendition(await plannedVideo(), "720p");
    const claims = await Promise.all(Array.from({ length: 10 }, () => processing.claimRendition(id)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("a deleted video gives no work", async () => {
    const id = await plannedVideo();
    await pgPool.query("UPDATE videos SET deleted_at = now() WHERE id = $1", [id]);
    expect(await claim(id, "480p")).toBeUndefined();
  });
});

describe("when is the video ready?", () => {
  it("as soon as 480p and 720p are, without waiting for 1080p", async () => {
    const id = await plannedVideo();
    await processing.completeRendition(await claim(id, "480p"), output);
    expect(await status(id)).toBe("processing");
    await processing.completeRendition(await claim(id, "720p"), output);
    expect(await status(id)).toBe("ready");
  });

  it("when both finish at the SAME moment too (write skew), 20 times in a row", async () => {
    for (let i = 0; i < 20; i++) {
      const id = await plannedVideo();
      const claims = [await claim(id, "480p"), await claim(id, "720p")];
      await Promise.all(claims.map((c) => processing.completeRendition(c, output)));
      expect(await status(id)).toBe("ready");
    }
  });

  it("a broken 1080p leaves it watchable; a broken 480p does not", async () => {
    const id = await plannedVideo();
    await processing.completeRendition(await claim(id, "480p"), output);
    await processing.completeRendition(await claim(id, "720p"), output);
    await processing.failRendition(await claim(id, "1080p"), { permanent: true, message: "x" }, policy);
    expect(await status(id)).toBe("ready");

    const other = await plannedVideo();
    await processing.failRendition(await claim(other, "480p"), { permanent: true, message: "bad codec" }, policy);
    expect(await getVideo(other)).toMatchObject({ status: "failed", failureReason: "480p: bad codec" });
  });
});

describe("failures", () => {
  it("temporary: waits longer each time, gives up after 3, then dead letter", async () => {
    const id = await plannedVideo();
    for (let attempt = 1; attempt <= 3; attempt++) {
      const c = await claim(id, "480p");
      expect(c.rendition.attempts).toBe(attempt);
      await processing.failRendition(c, temporary, policy);
    }
    expect(await rendition(id, "480p")).toMatchObject({ status: "failed", attempts: 3, error: "disk full" });
    expect((await events("transcode")).filter((e) => e.delayed)).toHaveLength(2);
    expect((await events("dead_letter")).map((e) => e.subject_id)).toEqual([id]);
    expect(await status(id)).toBe("failed");
  });

  it("permanent: gives up at once", async () => {
    const id = await uploadedVideo();
    const video = (await processing.beginPrepare(id))!;
    expect(await processing.failPrepare(video, { permanent: true, message: "corrupt" }, policy)).toBe("failed");
    expect(await getVideo(id)).toMatchObject({ status: "failed", failureReason: "corrupt" });
    expect(await events("prepare")).toHaveLength(0);
    expect(await events("dead_letter")).toHaveLength(1);
  });

  it("a person can retry: only the failed quality is made again", async () => {
    const id = await plannedVideo();
    await processing.completeRendition(await claim(id, "720p"), output);
    await processing.failRendition(await claim(id, "480p"), { permanent: true, message: "x" }, policy);

    expect(await processing.retryVideo(id)).toBe("restarted");
    expect(await status(id)).toBe("uploaded");
    await processing.startProcessing(id, HD);
    expect((await rendition(id, "720p")).status).toBe("ready");
    await processing.completeRendition(await claim(id, "480p"), output);
    expect(await getVideo(id)).toMatchObject({ status: "ready", failureReason: null });
    expect(await processing.retryVideo(id)).toBe("nothing_failed");
  });
});

describe("dead and zombie workers", () => {
  it("takes over from a silent worker; its late result is refused", async () => {
    const id = await plannedVideo();
    const zombie = await claim(id, "480p");
    await goSilent(zombie.rendition.id);
    expect(await processing.recoverSilent(60, policy)).toBe(1);
    const next = await claim(id, "480p");
    expect(next.rendition.attempts).toBe(2); // the crash counted

    expect(await processing.heartbeat(zombie, 90)).toBe(false);
    expect(await processing.completeRendition(zombie, output)).toBe(false);
    expect(await processing.failRendition(zombie, temporary, policy)).toBe(false);
    expect(await rendition(id, "480p")).toMatchObject({ status: "processing", claimId: next.claimId });
    expect(await processing.completeRendition(next, output)).toBe(true);
    expect((await rendition(id, "480p")).outputId).toBe(next.claimId); // the winner's folder
  });

  it("leaves a slow worker alone while it keeps reporting", async () => {
    const id = await plannedVideo();
    const c = await claim(id, "480p");
    await goSilent(c.rendition.id);
    await processing.heartbeat(c, 40);
    expect(await processing.recoverSilent(60, policy)).toBe(0);
  });

  it("5 workers recover at once: handled exactly once", async () => {
    const id = await plannedVideo();
    await goSilent((await claim(id, "480p")).rendition.id);
    const counts = await Promise.all(Array.from({ length: 5 }, () => processing.recoverSilent(60, policy)));
    expect(counts.reduce((a, b) => a + b)).toBe(1);
  });

  it("a file that kills every worker ends as failed, not in an endless loop", async () => {
    const id = await plannedVideo();
    for (let i = 0; i < 3; i++) {
      await goSilent((await claim(id, "480p")).rendition.id);
      await processing.recoverSilent(60, policy);
    }
    expect((await rendition(id, "480p")).status).toBe("failed");
  });

  it("a normal shutdown costs no attempt", async () => {
    const id = await plannedVideo();
    await processing.releaseRendition(await claim(id, "480p"));
    expect(await rendition(id, "480p")).toMatchObject({ status: "pending", attempts: 0 });
  });
});

describe("outbox", () => {
  it("keeps events while Redis is down and delivers them afterwards", async () => {
    const id = await plannedVideo();
    await expect(outbox.relay(() => Promise.reject(new Error("Redis down")))).rejects.toThrow("Redis down");
    expect((await events("transcode")).every((e) => e.published_at === null)).toBe(true);

    const sent: string[] = [];
    // 4 qualities + 1 transcript (Module 6)
    expect(await outbox.relay(async (m) => void sent.push(...m.map((x) => x.subjectId)))).toBe(5);
    expect(sent).toEqual([...(await processing.listRenditions(id)).map((r) => r.id), id]);
    expect(await outbox.relay(async () => {})).toBe(0);
  });

  it("5 relays at once deliver each event once and don't wait for each other", async () => {
    const ids = Array.from({ length: 50 }, () => crypto.randomUUID());
    await outbox.add("transcode", ids, { executor: db });
    const sent: string[] = [];
    const relay = () =>
      outbox.relay(async (m) => {
        await new Promise((r) => setTimeout(r, 50));
        sent.push(...m.map((x) => x.subjectId));
      }, 10);
    await Promise.all(Array.from({ length: 5 }, relay));
    expect(sent.toSorted()).toEqual(ids.toSorted());
  });

  it("holds a delayed retry back until it's due", async () => {
    await outbox.add("transcode", [crypto.randomUUID()], { executor: db, delayMs: 60_000 });
    expect(await outbox.relay(async () => {})).toBe(0);
  });

  it("asks again for work whose message got lost after it was sent", async () => {
    const waiting = await uploadedVideo();
    await plannedVideo();
    expect(await processing.redispatchNeglected(300)).toBe(1); // the video nobody asked for
    await outbox.relay(async () => {}); // sent... then Redis loses everything
    expect(await processing.redispatchNeglected(300)).toBe(0); // too early to worry
    await pgPool.query("UPDATE outbox_events SET published_at = now() - interval '10 minutes'");
    expect(await processing.redispatchNeglected(300)).toBe(5); // 1 check + 4 renditions
    expect((await events("prepare")).at(-1).subject_id).toBe(waiting);
  });

  it("deletes old delivered events, never undelivered ones", async () => {
    await outbox.add("transcode", [crypto.randomUUID(), crypto.randomUUID()], { executor: db });
    await pgPool.query("UPDATE outbox_events SET created_at = now() - interval '9 days'");
    await pgPool.query("UPDATE outbox_events SET published_at = now() - interval '8 days' WHERE id = (SELECT min(id) FROM outbox_events)");
    expect(await outbox.deleteOld(7)).toBe(1);
    expect(await events("transcode")).toHaveLength(1);
  });
});
