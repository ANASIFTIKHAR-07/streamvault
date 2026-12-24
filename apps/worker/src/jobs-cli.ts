/**
 * jobs-cli.ts: look after the dead-letter queue.
 *
 *   npm run jobs failed             what gave up, and why
 *   npm run jobs retry <videoId>    try again, after fixing the cause
 *   npm run jobs showcase <videoId> [off]   a demo video everyone signed in may watch
 *   npm run jobs thumbnail <videoId>         make (or remake) a video's thumbnail
 */
import { closeClients, getVideo, processing, setShowcase } from "@streamvault/shared";
import { saveThumbnail } from "./handlers.js";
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
} else if (command === "showcase" && videoId) {
  const on = process.argv[4] !== "off";
  console.log((await setShowcase(videoId, on)) ? `showcase ${on ? "on" : "off"}` : "no such ready video");
} else if (command === "thumbnail" && videoId) {
  const video = await getVideo(videoId);
  const ok = video && (await saveThumbnail(videoId, video.durationMs, new AbortController().signal));
  console.log(ok ? "thumbnail saved" : "no thumbnail: see the log");
} else {
  console.log("Usage: npm run jobs failed | retry <videoId> | showcase <videoId> [off] | thumbnail <videoId>");
  process.exitCode = 1;
}

await Promise.allSettled(Object.values(queues).map((q) => q.close()));
await closeClients();
