/** Guest accounts ("Try the demo") and showcase videos, through the API. */
import { closeClients, createVideo, pgPool, processing, setShowcase, transitionStatus, auth } from "@streamvault/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { browser, forgetLimits, signedIn } from "./setup/client.js";

const app = await buildApp();
const owner = await signedIn(app);
let demoId: string, privateId: string;

async function readyVideo(title: string) {
  const { id } = await createVideo({ ownerId: owner.userId, title, originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
  await transitionStatus(id, "uploading", "uploaded");
  await processing.startProcessing(id, { durationMs: 5000, width: 640, height: 360 });
  await transitionStatus(id, "processing", "ready");
  return id;
}

beforeEach(async () => {
  await pgPool.query("TRUNCATE videos, outbox_events CASCADE");
  await pgPool.query("DELETE FROM users WHERE is_guest");
  await forgetLimits();
  demoId = await readyVideo("Demo");
  privateId = await readyVideo("Private");
  expect(await setShowcase(demoId, true)).toBe(true);
});
afterAll(async () => {
  await app.close();
  await closeClients();
});

const newGuest = async () => {
  const visitor = browser(app);
  const res = await visitor.post("/auth/guest");
  return { visitor, res };
};

describe("Try the demo", () => {
  it("makes a guest account and signs it in at once", async () => {
    const { visitor, res } = await newGuest();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ guest: true, email: expect.stringMatching(/^guest-[0-9a-f]{8}@guest\.invalid$/) });
    expect((await visitor.inject("/auth/me")).json()).toMatchObject({ guest: true });
    const cookie = res.cookies.find((c) => c.name.endsWith("sv_login"))!;
    expect(cookie.maxAge).toBe(24 * 3600);
  });

  it("guests see the demo videos, never private ones", async () => {
    const { visitor } = await newGuest();
    const { videos } = (await visitor.inject("/videos")).json();
    expect(videos.map((v: { title: string }) => v.title)).toEqual(["Demo"]);
    expect(videos[0]).toMatchObject({ role: "viewer", showcase: true });
    expect((await visitor.inject(`/videos/${demoId}`)).statusCode).toBe(200);
    expect((await visitor.inject(`/videos/${privateId}`)).statusCode).toBe(404);
  });

  it("guests can't upload, invite people or change anything", async () => {
    const { visitor } = await newGuest();
    const upload = await visitor.post("/uploads", { title: "x", filename: "x.mp4", contentType: "video/mp4", sizeBytes: 10 });
    expect(upload.statusCode).toBe(403);
    expect(upload.json()).toEqual({ error: "guests_cannot_upload" });
    expect((await visitor.post(`/videos/${demoId}/viewers`, { email: "a@b.c" })).statusCode).toBe(404);
    expect((await visitor.post(`/videos/${demoId}/transcript`, { language: "en" })).statusCode).toBe(404);
  });

  it("one address can make 5 guests an hour", async () => {
    for (let i = 0; i < 5; i++) expect((await newGuest()).res.statusCode).toBe(201);
    expect((await newGuest()).res.statusCode).toBe(429);
  });

  it("an owner can't invite a guest to a private video", async () => {
    const { res } = await newGuest();
    const invite = await owner.post(`/videos/${privateId}/viewers`, { email: res.json().email });
    expect(invite.statusCode).toBe(404);
    expect(invite.json()).toEqual({ error: "no_such_account" });
  });

  it("a guest's password can't be used to sign in", async () => {
    const { res } = await newGuest();
    expect(await auth.checkPassword(res.json().email, "")).toBeUndefined();
  });

  it("an expired guest is signed out at once, then deleted with everything they had", async () => {
    const { visitor, res } = await newGuest();
    await pgPool.query("UPDATE users SET expires_at = now() - interval '1 second' WHERE id = $1", [res.json().id]);
    expect((await visitor.inject("/auth/me")).statusCode).toBe(401);
    expect(await auth.deleteExpiredGuests()).toBe(1);
    const { rows } = await pgPool.query("SELECT count(*)::int AS n FROM login_sessions WHERE user_id = $1", [res.json().id]);
    expect(rows[0].n).toBe(0);
  });
});

describe("showcase videos", () => {
  it("real accounts see them too, as demo videos", async () => {
    const other = await signedIn(app, "someone@test.local");
    const { videos } = (await other.inject("/videos")).json();
    expect(videos).toEqual([expect.objectContaining({ title: "Demo", showcase: true, role: "viewer" })]);
  });

  it("only a ready video can be a showcase", async () => {
    const { id } = await createVideo({ ownerId: owner.userId, title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 });
    expect(await setShowcase(id, true)).toBe(false);
  });

  it("turning it off hides it again", async () => {
    await setShowcase(demoId, false);
    const { visitor } = await newGuest();
    expect((await visitor.inject(`/videos/${demoId}`)).statusCode).toBe(404);
  });
});

describe("thumbnails", () => {
  it("only for who may watch; 404 when there's none yet", async () => {
    const { visitor } = await newGuest();
    expect((await visitor.inject(`/videos/${privateId}/thumbnail.jpg`)).statusCode).toBe(404);
    const res = await owner.inject(`/videos/${privateId}/thumbnail.jpg`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "no_thumbnail" });
  });
});
