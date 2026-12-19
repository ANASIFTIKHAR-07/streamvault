/**
 * routes.ts: reading videos. HTTP only. Behind requireLogin.
 *
 *   GET /videos             my own and the ones shared with me, the 50 newest
 *   GET /videos/:videoId    status, and the progress of every quality
 */
import { access, processing } from "@streamvault/shared";
import type { FastifyInstance } from "fastify";

export async function videoRoutes(app: FastifyInstance): Promise<void> {
  app.get("/videos", async (request) => {
    const visible = await access.listVideosFor(request.login.user.id, 50);
    return {
      videos: visible.map(({ video: { id, title, status, durationMs, createdAt }, role }) => ({
        videoId: id,
        title,
        status,
        durationMs,
        createdAt,
        role,
      })),
    };
  });

  app.get<{ Params: { videoId: string } }>("/videos/:videoId", async (request, reply) => {
    const found = await access.getVideoFor(request.login.user.id, request.params.videoId);
    if (!found) return reply.code(404).send({ error: "not_found" });
    const { video, role } = found;
    const renditions = await processing.listRenditions(video.id);
    return {
      videoId: video.id,
      title: video.title,
      status: video.status,
      failureReason: video.failureReason,
      durationMs: video.durationMs,
      role,
      // Only what a viewer may know: no claims, attempts or internal error texts.
      renditions: renditions
        .toSorted((a, b) => a.bitrateKbps - b.bitrateKbps)
        .map(({ quality, status, progressPercent }) => ({ quality, status, progressPercent })),
    };
  });
}
