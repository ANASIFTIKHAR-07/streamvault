/**
 * queues.ts: the BullMQ queues, one per kind of work.
 *
 * The queue's only job is to spread work over the workers. Retries, attempts and
 * "who has what" live in Postgres, so losing all of Redis loses nothing important.
 */
import { redis, type OutboxTopic, type outbox } from "@streamvault/shared";
import { Queue } from "bullmq";
import { config } from "./config.js";

export type JobData = { id: string };

const QUEUE_NAMES: Record<OutboxTopic, string> = {
  prepare: "prepare",
  transcode: "transcode",
  transcribe: "transcribe",
  dead_letter: "dead-letter", // nothing consumes it: a person looks (jobs-cli.ts)
};

export function createQueues() {
  const queue = (topic: OutboxTopic) =>
    new Queue<JobData>(QUEUE_NAMES[topic], {
      prefix: config.queuePrefix,
      connection: { ...config.redis, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
    }).on("error", () => {}); // connection problems are logged by the relay
  return {
    prepare: queue("prepare"),
    transcode: queue("transcode"),
    transcribe: queue("transcribe"),
    dead_letter: queue("dead_letter"),
  };
}
export type Queues = ReturnType<typeof createQueues>;

const PUBLISH_TIMEOUT_MS = 5_000;

/** Used by the outbox relay. Must fail QUICKLY: a database transaction is waiting for it. */
export async function publish(queues: Queues, messages: outbox.OutboxMessage[]): Promise<void> {
  await redis.ping(); // rejects at once when Redis is down
  const adding = (Object.keys(queues) as OutboxTopic[]).map(async (topic) => {
    const jobs = messages
      .filter((m) => m.topic === topic)
      // The subject is the job id, so BullMQ ignores it if that job is already waiting.
      .map(({ subjectId: id }) => ({ name: topic, data: { id }, opts: { jobId: id } }));
    if (jobs.length > 0) await queues[topic].addBulk(jobs);
  });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Redis did not answer in time")), PUBLISH_TIMEOUT_MS);
  });
  try {
    await Promise.race([Promise.all(adding), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
