/**
 * routes.ts: watching a video. HTTP only. All routes are behind requireLogin.
 *
 *   POST /videos/:videoId/play                      may I? → a ticket (cookie, 5 minutes)
 *   GET  /videos/:videoId/play/master.m3u8          which qualities exist    (ticket)
 *   GET  /videos/:videoId/play/:quality/index.m3u8  its segments             (ticket)
 *   GET  /videos/:videoId/play/keys/:number         the key for one minute   (ticket + database)
 *   GET  /videos/:videoId/progress                  where did I stop?
 *   POST /videos/:videoId/playback                  position + events, every 10 seconds
 *   GET  /videos/:videoId/stats                     for the owner
 *
 * The segments never pass through here, and they are encrypted. What we guard is the
 * KEY: 16 bytes per minute instead of megabytes. At every key we ask the database again
 * whether this person may (still) watch, and on this device.
 */
import { GetObjectCommand } from "@aws-sdk/client-s3";
import {
  PLAYBACK_EVENT_TYPES,
  access,
  devices,
  hlsOutputFolder,
  keys,
  playback,
  processing,
  s3,
} from "@streamvault/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../../config.js";
import { tooMany } from "../../rate-limit.js";
import { ownedVideo } from "../access/routes.js";
import { cookieRules } from "../auth/guard.js";
import { masterPlaylist, mediaPlaylist } from "./playlist.js";
import { TICKET_SECONDS, checkTicket, createTicket, type Ticket } from "./ticket.js";

// Postgres INTEGER holds 24 days in milliseconds; longer than any video we accept
const Milliseconds = z.number().int().min(0).max(2_000_000_000);

const PlayBody = z.object({ takeOver: z.boolean().default(false) });
const PlaybackBody = z.object({
  sessionId: z.uuid(),
  positionMs: Milliseconds,
  events: z
    .array(
      z.object({
        seq: z.number().int().min(1).max(1_000_000_000),
        type: z.enum(PLAYBACK_EVENT_TYPES),
        at: z.number().int().min(0).max(8e15),
        positionMs: Milliseconds,
        value: Milliseconds.optional(),
      }),
    )
    .max(200),
});

type Params = { Params: { videoId: string } };
const HLS = "application/vnd.apple.mpegurl";
const cookieName = (videoId: string) => `sv_ticket_${videoId}`; // two tabs, two videos

export async function playbackRoutes(app: FastifyInstance): Promise<void> {
  app.post<Params>("/videos/:videoId/play", async (request, reply) => {
    const body = PlayBody.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    const ticket = ticketFor(request);
    if (await tooMany(reply, "play", ticket.userId)) return reply;
    const problem = await mayPlay(ticket, body.data.takeOver);
    if (problem) return refuse(reply, problem);
    giveTicket(reply, ticket);
    return reply.code(204).send();
  });

  app.get<Params>("/videos/:videoId/play/master.m3u8", async (request, reply) => {
    if (!validTicket(request, reply)) return reply;
    const ready = (await processing.listRenditions(request.params.videoId)).filter(
      (r) => r.status === "ready",
    );
    if (ready.length === 0) return reply.code(409).send({ error: "not_ready" });
    return reply.type(HLS).header("cache-control", "private, no-store").send(masterPlaylist(ready));
  });

  app.get<{ Params: { videoId: string; quality: string } }>(
    "/videos/:videoId/play/:quality/index.m3u8",
    async (request, reply) => {
      if (!validTicket(request, reply)) return reply;
      const { videoId, quality } = request.params;
      const rendition = (await processing.listRenditions(videoId)).find(
        (r) => r.quality === quality && r.status === "ready",
      );
      if (!rendition) return refuse(reply, "not_found");
      const Key = hlsOutputFolder(videoId, quality, rendition.outputId!) + "index.m3u8";
      const file = await s3.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key }));
      const text = mediaPlaylist(await file.Body!.transformToString(), rendition, config.mediaBaseUrl);
      return reply.type(HLS).header("cache-control", "private, no-store").send(text);
    },
  );

  app.get<{ Params: { videoId: string; number: string } }>(
    "/videos/:videoId/play/keys/:number",
    async (request, reply) => {
      if (!validTicket(request, reply)) return reply;
      const ticket = ticketFor(request);
      if (await tooMany(reply, "key", ticket.userId)) return reply;
      // A ticket can be up to 5 minutes old. Has anything changed since?
      if (!(await access.getVideoFor(ticket.userId, ticket.videoId))) return refuse(reply, "not_found");
      if (!(await devices.isActive(ticket))) return refuse(reply, "other_device");

      const number = z.coerce.number().int().min(0).max(100_000).safeParse(request.params.number);
      const key = number.success && (await keys.getKey(ticket.videoId, number.data));
      if (!key) return refuse(reply, "not_found");
      return reply
        .type("application/octet-stream")
        .header("cache-control", "private, no-store")
        .send(key);
    },
  );

  app.get<Params>("/videos/:videoId/progress", async (request, reply) => {
    const { userId, videoId } = ticketFor(request);
    if (!(await access.getVideoFor(userId, videoId))) return refuse(reply, "not_found");
    return { positionMs: await playback.getPosition(userId, videoId) };
  });

  // Also the heartbeat: it keeps this device active and renews the ticket. And it's how a
  // player learns, within 10 seconds, that it has to stop.
  app.post<Params>("/videos/:videoId/playback", async (request, reply) => {
    const body = PlaybackBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    const ticket = ticketFor(request);
    const problem = await mayPlay(ticket, false);
    if (problem) return refuse(reply, problem);
    const { userId: viewerId, videoId } = ticket;
    if ((await playback.record({ ...body.data, viewerId, videoId })) === "not_found") {
      return refuse(reply, "not_found");
    }
    giveTicket(reply, ticket);
    return reply.code(204).send();
  });

  app.get<Params>("/videos/:videoId/stats", async (request, reply) => {
    const videoId = await ownedVideo(request, reply);
    return videoId ? playback.getStats(videoId) : reply;
  });
}

const ticketFor = (request: FastifyRequest): Ticket => ({
  userId: request.login.user.id,
  loginId: request.login.id,
  videoId: (request.params as { videoId: string }).videoId,
});

/** The full check: access to the video, then the device. */
async function mayPlay(ticket: Ticket, takeOver: boolean) {
  if (!(await access.getVideoFor(ticket.userId, ticket.videoId))) return "not_found";
  if (!(await devices.claim(ticket, takeOver))) return "other_device";
  return undefined;
}

function giveTicket(reply: FastifyReply, ticket: Ticket): void {
  void reply.setCookie(cookieName(ticket.videoId), createTicket(ticket, config.ticketSecret), {
    ...cookieRules,
    maxAge: TICKET_SECONDS,
  });
}

function validTicket(request: FastifyRequest, reply: FastifyReply): boolean {
  const ticket = ticketFor(request);
  const problem = checkTicket(request.cookies[cookieName(ticket.videoId)], ticket, config.ticketSecret);
  if (problem) void refuse(reply, problem);
  return !problem;
}

const STATUS = {
  not_found: 404,
  other_device: 409,
  ticket_missing: 403,
  ticket_invalid: 403,
  ticket_expired: 403,
} as const;
const refuse = (reply: FastifyReply, error: keyof typeof STATUS) =>
  reply.code(STATUS[error]).send({ error });
