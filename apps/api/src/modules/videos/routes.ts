/**
 * routes.ts: reading videos. HTTP only. Behind requireLogin.
 *
 *   GET /videos             my own and the ones shared with me, the 50 newest
 *   GET /videos/:videoId    status, and the progress of every quality
 *   GET /videos/:videoId/thumbnail.jpg   one still frame (private: only for who may watch)
 */
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { access, processing, s3, thumbnailKey } from "@streamvault/shared";
import { config } from "../../config.js";
import type { FastifyInstance } from "fastify";

export async function videoRoutes(app: FastifyInstance): Promise<void> {
  app.get("/videos", async (request) => {
    const visible = await access.listVideosFor(request.login.user.id, 50);
    return {
      videos: visible.map(({ video: { id, title, status, durationMs, createdAt, showcase }, role }) => ({
        videoId: id,
        title,
        status,
        durationMs,
        createdAt,
        role,
        showcase,
      })),
    };
  });

  app.get<{ Params: { videoId: string } }>("/videos/:videoId/thumbnail.jpg", async (request, reply) => {
    const found = await access.getVideoFor(request.login.user.id, request.params.videoId);
    if (!found) return reply.code(404).send({ error: "not_found" });
    try {
      const file = await s3.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: thumbnailKey(found.video.id) }));
      return reply
        .type("image/jpeg")
        .header("cache-control", "private, max-age=3600")
        .send(file.Body as NodeJS.ReadableStream);
    } catch (err) {
      if ((err as { name?: string }).name === "NoSuchKey") return reply.code(404).send({ error: "no_thumbnail" });
      throw err;
    }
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
      showcase: video.showcase,
      // Only what a viewer may know: no claims, attempts or internal error texts.
      renditions: renditions
        .toSorted((a, b) => a.bitrateKbps - b.bitrateKbps)
        .map(({ quality, status, progressPercent }) => ({ quality, status, progressPercent })),
    };
  });
}
