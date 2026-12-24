/**
 * loops.ts: small background loops that every worker runs. Running them in all
 * workers at once is safe, and it means there's no special machine that must not die.
 */
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { auth, logger, outbox, playback, processing, transcripts } from "@streamvault/shared";
import { config } from "./config.js";
import { publish, type Queues } from "./queues.js";

/** Repeat `pass`, waiting `intervalMs` after each. Returns a function that stops it. */
export function startLoop(
  name: string,
  intervalMs: number,
  pass: () => Promise<void>,
): () => Promise<void> {
  const stop = new AbortController();
  let failing = false;
  const running = (async () => {
    while (!stop.signal.aborted) {
      try {
        await pass();
        if (failing) logger.info(`${name}: working again`);
        failing = false;
      } catch (err) {
        // Say it once per outage, not every second.
        if (!failing) logger.warn({ err }, `${name}: not possible now, will keep trying`);
        failing = true;
      }
      await new Promise<void>((resolve) => {
        const wake = () => (clearTimeout(timer), stop.signal.removeEventListener("abort", wake), resolve());
        const timer = setTimeout(wake, intervalMs);
        stop.signal.addEventListener("abort", wake);
        if (stop.signal.aborted) wake();
      });
    }
  })();
  return () => (stop.abort(), running);
}

/** Outbox → Redis. */
export const startRelay = (queues: Queues) =>
  startLoop("outbox relay", 1_000, async () => {
    const batch = 100;
    while ((await outbox.relay((messages) => publish(queues, messages), batch)) === batch);
  });

/** Find work that got stuck. */
export const startRecovery = () =>
  startLoop("recovery", Math.min(15_000, (config.silentSeconds * 1000) / 4), async () => {
    await processing.recoverSilent(config.silentSeconds, config.retry);
    await transcripts.recoverSilent(config.silentSeconds, config.retry);
    const again =
      (await processing.redispatchNeglected(config.redispatchSeconds)) +
      (await transcripts.redispatchNeglected(config.redispatchSeconds));
    if (again > 0) logger.warn({ jobs: again }, "asked again for forgotten jobs");
  });

export const startHousekeeping = () =>
  startLoop("housekeeping", 3_600_000, async () => {
    await outbox.deleteOld();
    await playback.maintainPartitions();
    await auth.deleteExpiredLogins();
    const guests = await auth.deleteExpiredGuests();
    if (guests > 0) logger.info({ guests }, "expired demo guests deleted");
    await deleteLeftovers();
  });

/** A worker that was killed couldn't delete its temporary files. No job runs for a day. */
async function deleteLeftovers(): Promise<void> {
  const names = await readdir(config.tempDir).catch(() => []); // no folder yet: nothing to do
  for (const name of names) {
    const path = join(config.tempDir, name);
    const age = Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
    if (age > 24 * 3_600_000) await rm(path, { recursive: true, force: true });
  }
}
