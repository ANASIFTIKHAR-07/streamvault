/**
 * @streamvault/shared: everything the API and the worker have in common.
 *
 * Only what is listed here can be used from outside. Repositories are left out on
 * purpose: other code must go through the services, which hold the rules.
 */
export { baseConfig, loadEnv } from "./config.js";
export { logger } from "./logger.js";
export { closeClients, pgPool, redis, s3 } from "./clients.js";
export { db, type Db, type DbOrTx } from "./db/index.js";
export * from "./db/schema.js";
export { hlsFolder, hlsOutputFolder, originalKey } from "./storage-keys.js";
export * from "./modules/videos/service.js";
export * as access from "./modules/videos/access.js";
export * as auth from "./modules/auth/service.js";
export * as devices from "./modules/devices.js";
export * as keys from "./modules/keys.js";
export * as outbox from "./modules/outbox.js";
export * as playback from "./modules/playback/service.js";
export * as processing from "./modules/processing/service.js";
