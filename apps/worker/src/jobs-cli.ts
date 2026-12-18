/**
 * jobs-cli.ts: look after the dead-letter queue.
 *
 *   npm run jobs failed             what gave up, and why
 *   npm run jobs retry <videoId>    try again, after fixing the cause
 */
import { closeClients, getVideo, processing } from "@streamvault/shared";
import { createQueues } from "./queues.js";

const [command, videoId] = process.argv.slice(2);
const queues = createQueues();
const deadLetters = queues.dead_letter;

if (command === "failed") {
  const jobs = await deadLetters.getJobs(["waiting"]);
  for (const job of jobs) {
    const video = await getVideo(job.data.id);
    if (!video) continue;
    console.log(`${video.id}  ${video.title}  [${video.status}]`);
    if (video.status === "failed") console.log(`    ${video.failureReason}`);
    for (const r of await processing.listRenditions(video.id)) {
      if (r.status === "failed") console.log(`    ${r.quality}, ${r.attempts} attempts: ${r.error}`);
    }
  }
  console.log(`${jobs.length} in the dead-letter queue`);
} else if (command === "retry" && videoId) {
  const result = await processing.retryVideo(videoId);
  if (result !== "not_found") await deadLetters.remove(videoId);
  console.log(result);
} else {
  console.log("Usage: npm run jobs failed | npm run jobs retry <videoId>");
  process.exitCode = 1;
}

await Promise.allSettled(Object.values(queues).map((q) => q.close()));
await closeClients();
