/** INTEGRATION tests: signing up, in and out, over HTTP. */
import { closeClients, pgPool } from "@streamvault/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { LIMITS } from "../src/rate-limit.js";
import { browser, forgetLimits, signedIn } from "./setup/client.js";

const app = await buildApp();
beforeEach(async () => {
  await forgetLimits();
  await pgPool.query("TRUNCATE users CASCADE");
});
afterAll(async () => {
  await forgetLimits();
  await app.close();
  await closeClients();
});

const SARA = { email: "Sara@Test.local", password: "a long password" };

describe("signing up and in", () => {
  it("the login is in a cookie that scripts can't read, and nowhere else", async () => {
    const res = await browser(app).post("/auth/signup", SARA);
    expect(res.statusCode).toBe(201);
    const cookie = res.cookies.find((c) => c.name === "sv_login")!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    expect(res.body).not.toContain(cookie.value);
    expect(res.json()).toEqual({ id: expect.any(String), email: "sara@test.local", guest: false });
  });

  it("signs in and out; after signing out, a copy of the old cookie is worthless", async () => {
    const tab = browser(app);
    await tab.post("/auth/signup", SARA);
    expect((await tab.inject("/auth/me")).json().email).toBe("sara@test.local");
    const copy = browser(app, { ...tab.cookies });
    await tab.post("/auth/logout");
    expect((await tab.inject("/auth/me")).statusCode).toBe(401);
    expect((await copy.inject("/auth/me")).statusCode).toBe(401);
    expect((await tab.post("/auth/login", SARA)).statusCode).toBe(200);
    expect((await tab.inject("/auth/me")).statusCode).toBe(200);
  });

  it("never says whether the email or the password was wrong", async () => {
    await browser(app).post("/auth/signup", SARA);
    const wrongPassword = await browser(app).post("/auth/login", { ...SARA, password: "wrong password" });
    const wrongEmail = await browser(app).post("/auth/login", { ...SARA, email: "x@test.local" });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongEmail.body).toBe(wrongPassword.body);
  });

  it("refuses short passwords, bad emails and a second account", async () => {
    const sign = async (body: object) => (await browser(app).post("/auth/signup", body)).json().error;
    expect(await sign({ ...SARA, password: "short" })).toBe("weak_password");
    expect(await sign({ ...SARA, email: "nope" })).toBe("invalid_email");
    expect(await sign(SARA)).toBeUndefined();
    expect(await sign({ ...SARA, email: "SARA@test.local" })).toBe("email_taken");
  });
});

describe("protection", () => {
  it("every route except health and auth needs a login", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const routes: ["GET" | "POST" | "DELETE", string][] = [
      ["POST", "/uploads"], ["GET", `/uploads/${id}`], ["POST", `/uploads/${id}/part-urls`],
      ["POST", `/uploads/${id}/complete`], ["GET", "/videos"], ["GET", `/videos/${id}`],
      ["GET", `/videos/${id}/viewers`], ["POST", `/videos/${id}/viewers`], ["DELETE", `/videos/${id}/viewers/${id}`],
      ["POST", `/videos/${id}/play`], ["GET", `/videos/${id}/play/master.m3u8`], ["GET", `/videos/${id}/play/480p/index.m3u8`],
      ["GET", `/videos/${id}/play/keys/0`], ["GET", `/videos/${id}/progress`], ["POST", `/videos/${id}/playback`],
      ["GET", `/videos/${id}/stats`],
    ];
    for (const [method, url] of routes) {
      const res = await browser(app, { sv_login: "made-up" }).inject({ method, url });
      expect([url, res.statusCode]).toEqual([url, 401]);
    }
  });

  it("GATE: after too many wrong passwords even the right one has to wait", async () => {
    await browser(app).post("/auth/signup", SARA);
    for (let i = 0; i < LIMITS.login.max; i++) {
      expect((await browser(app).post("/auth/login", { ...SARA, password: "guess number " + i })).statusCode).toBe(401);
    }
    const res = await browser(app).post("/auth/login", SARA);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    // Another account is not affected.
    expect((await browser(app).post("/auth/login", { ...SARA, email: "x@test.local" })).statusCode).toBe(401);
  });

  it("another website can't act with my login", async () => {
    const me = await signedIn(app);
    const from = (origin: string) =>
      me.inject({ method: "POST", url: "/auth/logout", headers: { origin } });
    expect((await from("https://evil.example")).json()).toEqual({ error: "wrong_origin" });
    expect((await me.inject("/auth/me")).statusCode).toBe(200);
    expect((await from(config.web.origin)).statusCode).toBe(204);
  });
});
