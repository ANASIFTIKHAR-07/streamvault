/**
 * ticket.ts: a signed playback ticket. Pure functions, no I/O.
 *
 * It says: THIS user, on THIS device, may play THIS video, until THIS time. Anyone can
 * read it, but only we can make one: changing a single letter breaks the signature.
 *
 * SIGNED is not ENCRYPTED: never put a secret in here.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** Short, so a stolen ticket is soon worthless. The player renews it every 10 seconds. */
export const TICKET_SECONDS = 5 * 60;

export type Ticket = { userId: string; loginId: string; videoId: string };
type Signed = Ticket & { expiresAt: number };

const sign = (text: string, secret: string) =>
  createHmac("sha256", secret).update(`playback-ticket:${text}`).digest();

export function createTicket(ticket: Ticket, secret: string, now = Date.now()): string {
  const { userId, loginId, videoId } = ticket;
  const content: Signed = { userId, loginId, videoId, expiresAt: now + TICKET_SECONDS * 1000 };
  const text = Buffer.from(JSON.stringify(content)).toString("base64url");
  return `${text}.${sign(text, secret).toString("base64url")}`;
}

export type TicketProblem = "ticket_missing" | "ticket_invalid" | "ticket_expired";

/** What's wrong with it? Undefined = it's good for exactly this user, device and video. */
export function checkTicket(
  value: string | undefined,
  expected: Ticket,
  secret: string,
  now = Date.now(),
): TicketProblem | undefined {
  if (!value) return "ticket_missing";
  const [text = "", signature = ""] = value.split(".");
  const given = Buffer.from(signature, "base64url");
  const real = sign(text, secret);
  // The signature comes FIRST: until it's checked, the content is just text from a stranger.
  // timingSafeEqual takes equally long for any difference, so it gives no hints.
  if (given.length !== real.length || !timingSafeEqual(given, real)) return "ticket_invalid";
  const ticket = JSON.parse(Buffer.from(text, "base64url").toString()) as Signed;
  if (
    ticket.userId !== expected.userId ||
    ticket.loginId !== expected.loginId ||
    ticket.videoId !== expected.videoId
  ) {
    return "ticket_invalid";
  }
  return ticket.expiresAt <= now ? "ticket_expired" : undefined;
}
