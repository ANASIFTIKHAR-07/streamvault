/**
 * server.ts: the API's entry point (control plane).
 *
 * This file is the "composition root": it only WIRES things together
 * (logger + routes + shutdown). The actual logic lives in modules.
 */
import Fastify from "fastify";
import { config } from "./config.js"; // NodeNext ESM: import with .js even though the file is .ts
import { logger } from "./logger.js";
import { closeClients } from "./clients.js";
import { healthRoutes } from "./health.js";

const app = Fastify({ loggerInstance: logger });

await app.register(healthRoutes);

// When the server closes, close database/Redis/S3 connections too.
app.addHook("onClose", async () => {
  await closeClients();
});

/**
 * GRACEFUL SHUTDOWN
 * Ctrl+C sends SIGINT; Docker/hosting platforms send SIGTERM before stopping us.
 * Instead of dying mid-request, we: stop accepting new requests, let in-flight
 * requests finish, close connections cleanly, then exit.
 */
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return; // a second Ctrl+C shouldn't start a second shutdown
  shuttingDown = true;
  app.log.info({ signal }, "shutting down gracefully");

  // Safety net: if something hangs during shutdown, force-exit after 10s.
  setTimeout(() => {
    app.log.error("shutdown timed out, forcing exit");
    process.exit(1);
  }, 10_000).unref();

  try {
    await app.close(); // stops the server, then runs the onClose hook above
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, "error during shutdown");
    process.exit(1);
  }
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ port: config.api.port, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "failed to start");
  process.exit(1);
}
