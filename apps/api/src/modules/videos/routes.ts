/**
 * routes.ts: reading videos. HTTP only.
 *
 *   GET /videos             the 50 newest
 *   GET /videos/:videoId    status, and the progress of every quality
 */
import { getVideo, listNewestVideos, processing } from "@streamvault/shared";
import type { FastifyInstance } from "fastify";

export async function videoRoutes(app: FastifyInstance): Promise<void> {
  app.get("/videos", async () => {
    const videos = await listNewestVideos(50);
    return {
      videos: videos.map(({ id, title, status, durationMs, createdAt }) => ({
        videoId: id,
        title,
        status,
        durationMs,
        createdAt,
      })),
    };
  });

  app.get<{ Params: { videoId: string } }>("/videos/:videoId", async (request, reply) => {
    const video = await getVideo(request.params.videoId);
    if (!video) return reply.code(404).send({ error: "not_found" });
    const renditions = await processing.listRenditions(video.id);
    return {
      videoId: video.id,
      title: video.title,
      status: video.status,
      failureReason: video.failureReason,
      durationMs: video.durationMs,
      // Only what a viewer may know: no claims, attempts or internal error texts.
      renditions: renditions
        .toSorted((a, b) => a.bitrateKbps - b.bitrateKbps)
        .map(({ quality, status, progressPercent }) => ({ quality, status, progressPercent })),
    };
  });
}
