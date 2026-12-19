/** INTEGRATION tests: everything a player, an invited viewer and a thief can ask for. */
import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import {
  access, closeClients, createVideo, hlsOutputFolder, keys, originalKey, pgPool, playback, processing, redis, s3,
  transitionStatus,
} from "@streamvault/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { TICKET_SECONDS, createTicket } from "../src/modules/playback/ticket.js";
import { LIMITS } from "../src/rate-limit.js";
import { prepareBucket } from "../src/scripts/prepare-bucket.js";
import { forgetLimits, signedIn, type Client } from "./setup/client.js";

const Bucket = config.s3.bucket;
const app = await buildApp();
let owner: Client, sara: Client, friend: Client;
let id: string, output: string;

beforeAll(async () => {
  await playback.maintainPartitions();
  await prepareBucket();
});
beforeEach(async () => {
  await forgetLimits();
  await pgPool.query("TRUNCATE users, videos, outbox_events, playback_events CASCADE");
  [owner, sara, friend] = [await signedIn(app, "o@x"), await signedIn(app, "sara@x"), await signedIn(app, "friend@x")];
  id = await processingVideo();
  output = await finish("480p");
  await access.grant(id, sara.userId);
});
afterAll(async () => {
  await app.close();
  await closeClients();
});

async function processingVideo() {
  const input = { ownerId: owner.userId, title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 };
  const video = await createVideo(input);
  await transitionStatus(video.id, "uploading", "uploaded");
  await processing.startProcessing(video.id, { durationMs: 60_000, width: 1920, height: 1080 });
  await keys.ensureKeys(video.id, 50);
  return video.id;
}
async function finish(quality: string) {
  const r = (await processing.listRenditions(id)).find((x) => x.quality === quality)!;
  const claim = (await processing.claimRendition(r.id))!;
  const Body = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../keys/0"\n#EXTINF:6.0,\nseg_00000.ts\n#EXT-X-ENDLIST\n';
  await s3.send(new PutObjectCommand({ Bucket, Key: hlsOutputFolder(id, quality, claim.claimId) + "index.m3u8", Body }));
  await processing.completeRendition(claim, { sizeBytes: 9, peakBps: 1_500_000, averageBps: 900_000, codecs: "avc1.64001f,mp4a.40.2" });
  return claim.claimId;
}

const play = (who: Client, takeOver = false) => who.post(`/videos/${id}/play`, { takeOver });
const get = (who: Client, path: string) => who.inject(`/videos/${id}/play/${path}`);
const report = (who: Client, body: object = {}) =>
  who.post(`/videos/${id}/playback`, { sessionId: randomUUID(), positionMs: 0, events: [], ...body });
const answer = async (res: ReturnType<typeof get>) => {
  const r = await res;
  return r.statusCode < 300 ? r.statusCode : `${r.statusCode} ${r.json().error}`;
};

describe("an invited viewer", () => {
  it("gets a ticket, the playlists and the real key", async () => {
    const ticket = (await play(sara)).cookies[0]!;
    expect(ticket).toMatchObject({ name: `sv_ticket_${id}`, httpOnly: true, maxAge: TICKET_SECONDS });

    const master = await get(sara, "master.m3u8");
    expect(master.headers).toMatchObject({ "cache-control": "private, no-store" });
    expect(master.body).toBe(
      "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-INDEPENDENT-SEGMENTS\n" +
        '#EXT-X-STREAM-INF:BANDWIDTH=1500000,AVERAGE-BANDWIDTH=900000,RESOLUTION=854x480,CODECS="avc1.64001f,mp4a.40.2",NAME="480p"\n' +
        "480p/index.m3u8\n",
    );
    await finish("1080p");
    expect((await get(sara, "master.m3u8")).body.match(/STREAM-INF/g)).toHaveLength(2);

    const media = await get(sara, "480p/index.m3u8");
    expect(media.body).toContain(`\n${config.mediaBaseUrl}/videos/${id}/hls/480p/${output}/seg_00000.ts\n`);
    expect(await answer(get(sara, "720p/index.m3u8"))).toBe("404 not_found"); // not ready yet

    const key = await get(sara, "keys/0");
    expect(key.headers["cache-control"]).toBe("private, no-store");
    expect(key.rawPayload).toEqual(await keys.getKey(id, 0));
    for (const bad of ["9999", "-1", "x", "1.5"]) expect(await answer(get(sara, `keys/${bad}`))).toBe("404 not_found");
  });

  it("but may not see the statistics or invite others", async () => {
    expect((await sara.inject(`/videos/${id}/stats`)).statusCode).toBe(404);
    expect((await sara.post(`/videos/${id}/viewers`, { email: "friend@x.com" })).statusCode).toBe(404);
  });
});

describe("GATE: signed playback", () => {
  it("the friend who got Sara's link: no video, no ticket", async () => {
    expect((await friend.inject(`/videos/${id}`)).statusCode).toBe(404);
    expect(await answer(play(friend))).toBe("404 not_found");
    expect(await answer(get(friend, "master.m3u8"))).toBe("403 ticket_missing");
  });

  it("the friend who copied Sara's ticket: refused everywhere", async () => {
    await play(sara);
    friend.cookies[`sv_ticket_${id}`] = sara.cookies[`sv_ticket_${id}`]!;
    for (const path of ["master.m3u8", "480p/index.m3u8", "keys/0"]) {
      expect(await answer(get(friend, path))).toBe("403 ticket_invalid");
    }
  });

  it("expired and forged tickets", async () => {
    const { rows } = await pgPool.query("SELECT id FROM login_sessions WHERE user_id = $1", [sara.userId]);
    const mine = { userId: sara.userId, loginId: rows[0].id as string, videoId: id };
    const withTicket = (value: string) => {
      sara.cookies[`sv_ticket_${id}`] = value;
      return answer(get(sara, "master.m3u8"));
    };
    const old = Date.now() - TICKET_SECONDS * 1000 - 1;
    expect(await withTicket(createTicket(mine, config.ticketSecret))).toBe(200);
    expect(await withTicket(createTicket(mine, config.ticketSecret, old))).toBe("403 ticket_expired");
    expect(await withTicket(createTicket(mine, "a".repeat(32)))).toBe("403 ticket_invalid");
  });
});

describe("taking access away", () => {
  it("stops the next key and the next report at once, although the ticket is still good", async () => {
    await play(sara);
    expect(await answer(get(sara, "keys/0"))).toBe(200);
    const res = await owner.inject({ method: "DELETE", url: `/videos/${id}/viewers/${sara.userId}` });
    expect(res.statusCode).toBe(204);
    expect(await answer(get(sara, "master.m3u8"))).toBe(200); // the ticket itself is fine...
    expect(await answer(get(sara, "keys/1"))).toBe("404 not_found"); // ...but opens nothing
    expect(await answer(report(sara))).toBe("404 not_found");
    expect(await answer(play(sara))).toBe("404 not_found");
  });
});

describe("GATE: one active device", () => {
  it("the phone takes over; the laptop gets no keys and can't overwrite the position", async () => {
    const laptop = sara;
    const phone = await signedIn(app, "sara@x");
    await play(laptop);
    await report(laptop, { positionMs: 5_000 });
    expect(await answer(play(phone))).toBe("409 other_device");
    expect(await answer(get(phone, "keys/0"))).toBe("403 ticket_missing");

    expect(await answer(play(phone, true))).toBe(204);
    await report(phone, { positionMs: 9_000 });
    expect(await answer(get(laptop, "keys/0"))).toBe("409 other_device");
    expect(await answer(report(laptop, { positionMs: 1_000 }))).toBe("409 other_device");
    expect((await phone.inject(`/videos/${id}/progress`)).json()).toEqual({ positionMs: 9_000 });
    expect(await answer(get(phone, "keys/0"))).toBe(200);
  });
});

describe("GATE: rate limits", () => {
  it("someone who collects all keys is stopped; others can still watch", async () => {
    await play(sara);
    const codes = await Promise.all(
      Array.from({ length: 50 }, async (_, n) => (await get(sara, `keys/${n}`)).statusCode),
    );
    expect(codes.filter((c) => c === 200)).toHaveLength(LIMITS.key.max);
    expect(codes.filter((c) => c === 429)).toHaveLength(50 - LIMITS.key.max);
    await play(owner);
    expect(await answer(get(owner, "keys/0"))).toBe(200);
  });

  it("without Redis, watching still works", async () => {
    await play(sara);
    const spy = vi.spyOn(redis, "eval").mockRejectedValue(new Error("redis is down"));
    expect(await answer(get(sara, "keys/0"))).toBe(200);
    spy.mockImplementation(() => new Promise(() => {}) as never); // frozen instead of down
    expect(await answer(get(sara, "keys/0"))).toBe(200);
    spy.mockRestore();
  });
});

describe("who can watch", () => {
  it("the owner invites by email, sees the list, and removes", async () => {
    const invite = (email: string) => owner.post(`/videos/${id}/viewers`, { email });
    const f = await signedIn(app, "friend@example.com");
    expect((await invite("Friend@Example.com")).json()).toEqual({ id: f.userId, email: "friend@example.com" });
    expect((await f.inject("/videos")).json().videos).toMatchObject([{ videoId: id, role: "viewer" }]);
    const { viewers } = (await owner.inject(`/videos/${id}/viewers`)).json();
    expect(viewers.map((v: { id: string }) => v.id).toSorted()).toEqual([sara.userId, f.userId].toSorted());
    expect((await invite("unknown@example.com")).json()).toEqual({ error: "no_such_account" });
    expect((await invite("nonsense")).json()).toEqual({ error: "invalid_email" });
  });
});

describe("storage access", () => {
  it("anyone may read segments; nobody may read playlists or originals, list, or write", async () => {
    const folder = hlsOutputFolder(id, "480p", output);
    for (const Key of [folder + "seg_00000.ts", originalKey(id)]) {
      await s3.send(new PutObjectCommand({ Bucket, Key, Body: "x" }));
    }
    const read = (path: string) => fetch(`${config.mediaBaseUrl}/${path}`, { headers: { origin: config.web.origin } });
    const ok = await read(folder + "seg_00000.ts");
    expect([ok.status, ok.headers.get("access-control-allow-origin")]).toEqual([200, config.web.origin]);
    for (const path of [folder + "index.m3u8", originalKey(id), "?list-type=2"]) {
      expect([path, (await read(path)).status]).toEqual([path, 403]);
    }
    const write = await fetch(`${config.mediaBaseUrl}/${folder}seg_00000.ts`, { method: "PUT", body: "evil" });
    expect(write.status).toBe(403);
  });
});

describe("reports", () => {
  it("saves position and events under the account, and renews the ticket", async () => {
    await play(sara);
    const events = [{ seq: 1, type: "start", at: Date.now(), positionMs: 0, value: 320 }];
    const res = await report(sara, { positionMs: 42_000, events });
    expect(res.cookies.map((c) => c.name)).toEqual([`sv_ticket_${id}`]);
    expect((await sara.inject(`/videos/${id}/progress`)).json()).toEqual({ positionMs: 42_000 });
    expect((await owner.inject(`/videos/${id}/stats`)).json()).toMatchObject({ viewers: 1, startupP50Ms: 320 });
  });
  it("refuses nonsense", async () => {
    expect((await report(sara, { positionMs: -1 })).statusCode).toBe(400);
    expect((await report(sara, { events: [{ seq: 1, type: "hack", at: 0, positionMs: 0 }] })).statusCode).toBe(400);
  });
});
