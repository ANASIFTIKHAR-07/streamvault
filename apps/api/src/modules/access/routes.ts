/**
 * routes.ts: who may watch my video? Owners only.
 *
 *   GET    /videos/:videoId/viewers
 *   POST   /videos/:videoId/viewers            { email }
 *   DELETE /videos/:videoId/viewers/:userId
 */
import { access, auth } from "@streamvault/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { tooMany } from "../../rate-limit.js";

const InviteBody = z.object({ email: z.string().trim().max(254).pipe(z.email()) });
type Params = { Params: { videoId: string } };

export async function accessRoutes(app: FastifyInstance): Promise<void> {
  app.get<Params>("/videos/:videoId/viewers", async (request, reply) => {
    const videoId = await ownedVideo(request, reply);
    if (!videoId) return reply;
    return { viewers: await auth.listAccounts(await access.listViewerIds(videoId)) };
  });

  app.post<Params>("/videos/:videoId/viewers", async (request, reply) => {
    const videoId = await ownedVideo(request, reply);
    if (!videoId) return reply;
    const body = InviteBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_email" });
    const me = request.login.user;
    if (await tooMany(reply, "invite", me.id)) return reply;
    const account = await auth.findAccountByEmail(body.data.email);
    if (!account) return reply.code(404).send({ error: "no_such_account" });
    if (account.id === me.id) return reply.code(409).send({ error: "already_owner" });
    await access.grant(videoId, account.id);
    return reply.code(201).send({ id: account.id, email: account.email });
  });

  app.delete<{ Params: { videoId: string; userId: string } }>(
    "/videos/:videoId/viewers/:userId",
    async (request, reply) => {
      const videoId = await ownedVideo(request, reply);
      if (!videoId) return reply;
      await access.revoke(videoId, request.params.userId);
      return reply.code(204).send();
    },
  );
}

/** The video's id if it belongs to the caller. Otherwise 404, the same as "doesn't exist". */
export async function ownedVideo(
  request: FastifyRequest<Params>,
  reply: FastifyReply,
): Promise<string | undefined> {
  const found = await access.getVideoFor(request.login.user.id, request.params.videoId);
  if (found?.role === "owner") return found.video.id;
  void reply.code(404).send({ error: "not_found" });
  return undefined;
}
