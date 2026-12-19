/** UNIT tests: GATE "expired, forged or other-user tokens are rejected". */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TICKET_SECONDS, checkTicket, createTicket } from "../src/modules/playback/ticket.js";

const SECRET = "x".repeat(32);
const sara = { userId: "sara", loginId: "laptop", videoId: "film" };
const ticket = createTicket(sara, SECRET, 0);
const [text, signature] = ticket.split(".") as [string, string];
const check = (value: string | undefined, who = sara, now = 1000) => checkTicket(value, who, SECRET, now);
const encode = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("playback ticket", () => {
  it("works for its user, device and video, for 5 minutes", () => {
    expect(check(ticket)).toBeUndefined();
    expect(check(ticket, sara, TICKET_SECONDS * 1000 - 1)).toBeUndefined();
    expect(check(ticket, sara, TICKET_SECONDS * 1000)).toBe("ticket_expired");
  });
  it("doesn't work for another user, device or video", () => {
    for (const other of [{ userId: "friend" }, { loginId: "phone" }, { videoId: "other" }]) {
      expect(check(ticket, { ...sara, ...other })).toBe("ticket_invalid");
    }
  });
  it("can't be changed", () => {
    const longer = encode({ ...sara, expiresAt: 9e15 });
    const friend = { ...sara, userId: "friend" };
    const wrongSecret = createHmac("sha256", "guess").update(`playback-ticket:${longer}`).digest("base64url");
    expect(check(`${longer}.${signature}`)).toBe("ticket_invalid");
    expect(check(`${longer}.${wrongSecret}`)).toBe("ticket_invalid");
    expect(check(`${encode({ ...friend, expiresAt: 9e15 })}.${signature}`, friend)).toBe("ticket_invalid");
    for (const broken of ["", ".", text, `${text}.`, `${text}.${signature}x`, `.${signature}`, "💥.💥"]) {
      expect(check(broken)).toMatch(/ticket_(invalid|missing)/);
    }
  });
});
