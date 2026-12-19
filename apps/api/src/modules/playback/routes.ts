/**
 * routes.ts: watching a video. HTTP only.
 *
 *   GET  /videos/:videoId/master.m3u8   which qualities exist (the player starts here)
 *   GET  /videos/:videoId/progress      where did this viewer stop?
 *   POST /videos/:videoId/playback      position + events, every 10 seconds
 *   GET  /videos/:videoId/stats         viewers, watch time, stalls, startup time
 *
 * The segments themselves never pass through here: the player gets them from storage
 * (later a CDN), like uploads, only in the other direction.
 *
 * The viewer is a random id in the X-Viewer-Id header. It proves nothing; real accounts
 * and signed playback come in Module 5.
 */
import { PLAYBACK_EVENT_TYPES, getVideo, playback, processing } from "@streamvault/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../../config.js";
import { masterPlaylist } from "./playlist.js";

// Postgres INTEGER holds 24 days in milliseconds; longer than any video we accept
const Milliseconds = z.number().int().min(0).max(2_000_000_000);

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

export async function playbackRoutes(app: FastifyInstance): Promise<void> {
  app.get<Params>("/videos/:videoId/master.m3u8", async (request, reply) => {
    const video = await getVideo(request.params.videoId);
    if (!video) return notFound(reply);
    const ready = (await processing.listRenditions(video.id)).filter((r) => r.status === "ready");
    if (ready.length === 0) return reply.code(409).send({ error: "not_ready", status: video.status });
    return reply
      .type("application/vnd.apple.mpegurl")
      .header("cache-control", "public, max-age=5") // changes when another quality is ready
      .send(masterPlaylist(video.id, ready, config.mediaBaseUrl));
  });

  app.get<Params>("/videos/:videoId/progress", async (request, reply) => {
    const viewerId = viewerOf(request);
    if (!viewerId) return noViewer(reply);
    const video = await getVideo(request.params.videoId);
    if (!video) return notFound(reply);
    return { positionMs: await playback.getPosition(viewerId, video.id) };
  });

  app.post<Params>("/videos/:videoId/playback", async (request, reply) => {
    const viewerId = viewerOf(request);
    if (!viewerId) return noViewer(reply);
    const body = PlaybackBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    const { videoId } = request.params;
    const result = await playback.record({ ...body.data, viewerId, videoId });
    return result === "saved" ? reply.code(204).send() : notFound(reply);
  });

  app.get<Params>("/videos/:videoId/stats", async (request, reply) => {
    const video = await getVideo(request.params.videoId);
    if (!video) return notFound(reply);
    return playback.getStats(video.id);
  });
}

function viewerOf(request: FastifyRequest): string | undefined {
  return z.uuid().safeParse(request.headers["x-viewer-id"]).data;
}
const noViewer = (reply: FastifyReply) => reply.code(400).send({ error: "missing_viewer_id" });
const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found" });
