/**
 * server.ts: the API's entry point (control plane).
 *
 * This file is the "composition root": it only WIRES things together
 * (app + background cleanup + shutdown). The actual logic lives in modules.
 */
import { config } from "./config.js"; // NodeNext ESM: import with .js even though the file is .ts
import { buildApp } from "./app.js";
import { closeClients } from "@streamvault/shared";
import { startUploadCleanup } from "./modules/uploads/cleanup-job.js";

const app = await buildApp();
let stopCleanup: (() => Promise<void>) | undefined;

// When the server closes, close database/Redis/S3 connections too.
app.addHook("onClose", async () => {
  await stopCleanup?.(); // it uses the connections, so stop it first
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
  stopCleanup = startUploadCleanup();
} catch (err) {
  app.log.error({ err }, "failed to start");
  process.exit(1);
}
