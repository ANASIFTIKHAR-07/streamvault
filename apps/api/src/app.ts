/**
 * app.ts: builds the Fastify app (logger + routes) without starting it.
 * server.ts listens on a port; tests call the same app directly, with no port.
 */
import cookie from "@fastify/cookie";
import Fastify, { type FastifyError } from "fastify";
import { healthRoutes } from "./health.js";
import { logger } from "@streamvault/shared";
import { config } from "./config.js";
import { accessRoutes } from "./modules/access/routes.js";
import { aiRoutes } from "./modules/ai/routes.js";
import { refuseOtherSites, requireLogin } from "./modules/auth/guard.js";
import { authRoutes } from "./modules/auth/routes.js";
import { videoRoutes } from "./modules/videos/routes.js";
import { playbackRoutes } from "./modules/playback/routes.js";
import { uploadRoutes } from "./modules/uploads/routes.js";

export async function buildApp() {
  const app = Fastify({
    loggerInstance: logger,
    // Behind nginx every request comes from nginx; this makes request.ip the visitor's
    // address again, but only when the request really came through our proxy.
    trustProxy: config.trustProxy,
    // nginx gives each request an id; logging it lets one request be followed through both logs.
    requestIdHeader: "x-request-id",
  });
  // Unexpected errors: full details go to OUR log, never to the client. A message
  // like "connect ECONNREFUSED postgres:5432" tells an attacker how we're built.
  app.setErrorHandler((err: FastifyError, request, reply) => {
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: "invalid_request", message: err.message });
    request.log.error({ err }, "request failed");
    return reply.code(500).send({ error: "internal_error" });
  });

  await app.register(cookie);
  app.addHook("onRequest", refuseOtherSites);

  await app.register(healthRoutes);
  await app.register(authRoutes);
  // Everything registered in here needs a login. A new route is protected by default;
  // forgetting a check can't open it to the world.
  await app.register(async (members) => {
    members.addHook("preHandler", requireLogin);
    await members.register(uploadRoutes);
    await members.register(videoRoutes);
    await members.register(accessRoutes);
    await members.register(playbackRoutes);
    await members.register(aiRoutes);
  });
  return app;
}
