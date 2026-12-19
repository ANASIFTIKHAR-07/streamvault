/**
 * app.ts: builds the Fastify app (logger + routes) without starting it.
 * server.ts listens on a port; tests call the same app directly, with no port.
 */
import Fastify, { type FastifyError } from "fastify";
import { healthRoutes } from "./health.js";
import { logger } from "@streamvault/shared";
import { videoRoutes } from "./modules/videos/routes.js";
import { playbackRoutes } from "./modules/playback/routes.js";
import { uploadRoutes } from "./modules/uploads/routes.js";

export async function buildApp() {
  const app = Fastify({ loggerInstance: logger });
  // Unexpected errors: full details go to OUR log, never to the client. A message
  // like "connect ECONNREFUSED postgres:5432" tells an attacker how we're built.
  app.setErrorHandler((err: FastifyError, request, reply) => {
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: "invalid_request", message: err.message });
    request.log.error({ err }, "request failed");
    return reply.code(500).send({ error: "internal_error" });
  });

  await app.register(healthRoutes);
  await app.register(uploadRoutes);
  await app.register(videoRoutes);
  await app.register(playbackRoutes);
  return app;
}
