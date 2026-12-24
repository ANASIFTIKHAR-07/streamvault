/** INTEGRATION tests: accounts, access, devices and keys against real Postgres. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { access, auth, closeClients, createVideo, deleteVideo, devices, keys, pgPool } from "../../src/index.js";
import { testUser } from "../setup/owner.js";

beforeEach(async () => {
  await pgPool.query("TRUNCATE users CASCADE");
});
afterAll(closeClients);

const newVideo = async (ownerId: string) =>
  (await createVideo({ ownerId, title: "t", originalFilename: "f.mp4", contentType: "video/mp4", sizeBytes: 1 })).id;
const account = async (email: string) => {
  const a = await auth.signUp(email, "correct horse battery");
  if (a === "email_taken") throw new Error(a);
  return a;
};

describe("accounts", () => {
  it("one account per email, whatever the capitals, also when two sign up together", async () => {
    const both = await Promise.all([auth.signUp("Sara@X.com ", "password-one"), auth.signUp("sara@x.com", "password-two")]);
    expect(both.filter((r) => r === "email_taken")).toHaveLength(1);
  });

  it("checks passwords; equal passwords are stored differently and never readable", async () => {
    await account("a@x.com");
    await account("b@x.com");
    expect((await auth.checkPassword("A@x.com", "correct horse battery"))?.email).toBe("a@x.com");
    expect(await auth.checkPassword("a@x.com", "wrong horse battery")).toBeUndefined();
    expect(await auth.checkPassword("nobody@x.com", "correct horse battery")).toBeUndefined();
    const { rows } = await pgPool.query("SELECT password_hash AS h FROM users");
    expect(rows[0].h).not.toBe(rows[1].h);
    expect(rows[0].h).not.toContain("horse");
  });

  it("a login ends at once on sign-out and after expiry; the token isn't in the database", async () => {
    const { id } = await account("a@x.com");
    const [one, two] = [await auth.startLogin(id), await auth.startLogin(id)];
    expect((await auth.findLogin(one))?.user).toEqual({ id, email: "a@x.com", guest: false });
    const { rows } = await pgPool.query("SELECT * FROM login_sessions");
    expect(JSON.stringify(rows)).not.toContain(one);

    await auth.endLogin(one);
    expect(await auth.findLogin(one)).toBeUndefined();
    expect(await auth.findLogin(two)).toBeDefined();
    await pgPool.query("UPDATE login_sessions SET expires_at = now() - interval '1 second'");
    expect(await auth.findLogin(two)).toBeUndefined();
    await auth.deleteExpiredLogins();
    expect((await pgPool.query("SELECT 1 FROM login_sessions")).rowCount).toBe(0);
  });

  it("using a login keeps it alive", async () => {
    const token = await auth.startLogin((await account("a@x.com")).id);
    await pgPool.query("UPDATE login_sessions SET expires_at = now() + interval '1 day'");
    await auth.findLogin(token);
    const { rows } = await pgPool.query("SELECT expires_at > now() + interval '29 days' AS ok FROM login_sessions");
    expect(rows).toEqual([{ ok: true }]);
  });
});

describe("access", () => {
  it("owner and invited viewers only; taking access away works at once", async () => {
    const [owner, sara, friend] = [await testUser("o@x"), await testUser("s@x"), await testUser("f@x")];
    const id = await newVideo(owner);
    expect((await access.getVideoFor(owner, id))?.role).toBe("owner");
    expect(await access.getVideoFor(sara, id)).toBeUndefined();

    await access.grant(id, sara);
    await access.grant(id, sara); // twice is fine
    expect((await access.getVideoFor(sara, id))?.role).toBe("viewer");
    expect(await access.getVideoFor(friend, id)).toBeUndefined();
    expect(await access.listViewerIds(id)).toEqual([sara]);
    expect((await access.listVideosFor(sara, 10)).map((v) => [v.video.id, v.role])).toEqual([[id, "viewer"]]);
    expect(await access.listVideosFor(friend, 10)).toEqual([]);

    await access.revoke(id, sara);
    expect(await access.getVideoFor(sara, id)).toBeUndefined();
  });

  it("a video shared with several people is listed once, and deleted ones not at all", async () => {
    const owner = await testUser("o@x");
    const id = await newVideo(owner);
    await access.grant(id, await testUser("a@x"));
    await access.grant(id, await testUser("b@x"));
    expect(await access.listVideosFor(owner, 10)).toHaveLength(1);
    await deleteVideo(id);
    expect(await access.listVideosFor(owner, 10)).toEqual([]);
    expect(await access.getVideoFor(owner, id)).toBeUndefined();
  });
});

describe("one active device", () => {
  async function twoDevices() {
    const { id: userId } = await account("sara@x.com");
    const device = async () => ({ userId, loginId: (await auth.findLogin(await auth.startLogin(userId)))!.id });
    return [await device(), await device()] as const;
  }

  it("opening doesn't steal, 'watch here' does, and the old device is out", async () => {
    const [laptop, phone] = await twoDevices();
    expect(await devices.claim(laptop)).toBe(true);
    expect(await devices.claim(phone)).toBe(false);
    expect(await devices.claim(laptop)).toBe(true); // keeps going
    expect(await devices.claim(phone, true)).toBe(true);
    expect([await devices.isActive(laptop), await devices.isActive(phone)]).toEqual([false, true]);
    expect(await devices.claim(laptop)).toBe(false);
  });

  it("a silent device (empty battery) blocks nobody", async () => {
    const [laptop, phone] = await twoDevices();
    await devices.claim(laptop);
    await pgPool.query("UPDATE active_devices SET last_seen_at = now() - interval '31 seconds'");
    expect(await devices.claim(phone)).toBe(true);
  });

  it("10 devices at the same moment: exactly one wins", async () => {
    const { id: userId } = await account("sara@x.com");
    const all = await Promise.all(
      Array.from({ length: 10 }, async () => ({ userId, loginId: (await auth.findLogin(await auth.startLogin(userId)))!.id })),
    );
    const won = await Promise.all(all.map((d) => devices.claim(d)));
    expect(won.filter(Boolean)).toHaveLength(1);
  });
});

describe("video keys", () => {
  it("four workers at once get the same keys; they're stored locked", async () => {
    const id = await newVideo(await testUser());
    const sets = await Promise.all(Array.from({ length: 4 }, () => keys.ensureKeys(id, 3)));
    for (const set of sets) expect(set).toEqual(sets[0]);
    expect(new Set(sets[0]!.map(String)).size).toBe(3);
    expect(await keys.getKey(id, 2)).toEqual(sets[0]![2]);
    expect(await keys.getKey(id, 3)).toBeUndefined();
    const { rows } = await pgPool.query("SELECT encrypted_key AS k FROM video_keys ORDER BY key_number");
    expect(rows[0].k.includes(sets[0]![0]!)).toBe(false);
  });

  it("a locked key copied to another video doesn't open there", async () => {
    const owner = await testUser();
    const [a, b] = [await newVideo(owner), await newVideo(owner)];
    await keys.ensureKeys(a, 1);
    await pgPool.query("INSERT INTO video_keys SELECT $2, key_number, encrypted_key FROM video_keys WHERE video_id = $1", [a, b]);
    await expect(keys.getKey(b, 0)).rejects.toThrow();
    expect(await keys.getKey(randomUUID(), 0)).toBeUndefined();
  });
});
