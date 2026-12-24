/**
 * routes.ts: HTTP only. Validate input, call the service, translate the result.
 *
 *   POST /uploads                      start          → videoId, part size, part count
 *   GET  /uploads/:videoId             progress       → which parts have arrived (resume)
 *   POST /uploads/:videoId/part-urls   sign URLs      → browser PUTs parts to storage
 *   POST /uploads/:videoId/complete    join + finish  → safe to repeat
 *
 * File bytes never come here. Fastify also refuses bodies over 1 MB by default.
 * Behind requireLogin, and everyone only sees their own uploads.
 */
import { SPOKEN_LANGUAGES } from "@streamvault/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ownedVideo } from "../access/routes.js";
import * as uploads from "./service.js";

const StartBody = z.object({
  title: z.string().trim().min(1).max(200),
  filename: z.string().trim().min(1).max(255),
  contentType: z
    .string()
    .max(100)
    .regex(/^video\/[\w.+-]+$/, "must be a video type, e.g. video/mp4"),
  sizeBytes: z.number().int().positive(),
  // What the speech is in. The speech service can't detect Urdu by itself (ADR 0006).
  spokenLanguage: z.enum(SPOKEN_LANGUAGES).default("ur"),
});

const PartUrlsBody = z.object({
  partNumbers: z.array(z.number().int().positive()).min(1).max(100),
});

type Params = { Params: { videoId: string } };

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  // Someone else's upload answers like one that doesn't exist.
  app.addHook("preHandler", async (request, reply) => {
    // Demo visitors watch and ask; uploading (which costs storage and speech credit) needs an account.
    if (request.login.user.guest) return reply.code(403).send({ error: "guests_cannot_upload" });
    const { videoId } = request.params as { videoId?: string };
    if (videoId && !(await ownedVideo(request as FastifyRequest<Params>, reply))) return reply;
  });

  app.post("/uploads", async (request, reply) => {
    const body = StartBody.safeParse(request.body);
    if (!body.success) return invalid(reply, body.error);
    const { filename, ...rest } = body.data;
    const result = await uploads.startUpload({ ...rest, originalFilename: filename, ownerId: request.login.user.id });
    if (!result.ok) return fail(reply, result);
    const { ok: _, ...upload } = result;
    return reply.code(201).send(upload);
  });

  app.get<Params>("/uploads/:videoId", async (request, reply) => {
    const result = await uploads.getProgress(request.params.videoId);
    if (!result.ok) return fail(reply, result);
    const { video, partSizeBytes, totalParts, uploadedParts, expiresAt } = result;
    return {
      videoId: video.id,
      status: video.status,
      filename: video.originalFilename,
      sizeBytes: video.sizeBytes,
      partSizeBytes,
      totalParts,
      uploadedParts,
      expiresAt,
    };
  });

  app.post<Params>("/uploads/:videoId/part-urls", async (request, reply) => {
    const body = PartUrlsBody.safeParse(request.body);
    if (!body.success) return invalid(reply, body.error);
    const result = await uploads.signParts(request.params.videoId, body.data.partNumbers);
    if (!result.ok) return fail(reply, result);
    return { parts: result.parts, expiresAt: result.expiresAt };
  });

  app.post<Params>("/uploads/:videoId/complete", async (request, reply) => {
    const result = await uploads.completeUpload(request.params.videoId);
    if (!result.ok) return fail(reply, result);
    return { videoId: result.videoId, status: result.status };
  });
}

const HTTP_STATUS = {
  not_found: 404,
  invalid_part_number: 400,
  parts_missing: 409, // keep going: send these parts, then complete again
  upload_closed: 410, // Gone: already finished or expired
  upload_lost: 410,
  file_too_large: 413,
  size_mismatch: 422,
} as const;

/** Every expected failure looks the same to clients: { error: "code", ...details }. */
function fail(reply: FastifyReply, result: { ok: false; reason: keyof typeof HTTP_STATUS }) {
  const { ok: _, reason, ...details } = result;
  return reply.code(HTTP_STATUS[reason]).send({ error: reason, ...details });
}

function invalid(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({
    error: "invalid_request",
    issues: error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  });
}
