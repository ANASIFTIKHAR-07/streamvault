# ADR 0003: Video Processing

- **Status:** Accepted
- **Date:** 2026-12-19
- **Module:** 3 (Async processing)
- **Builds on:** ADR 0001 D5–D11 (separate worker, state machine, idempotent work)

## The flow

```
 API                        Postgres                  Redis            Workers (1..N)
  │ complete upload            │                        │                   │
  │ status = uploaded ────────►│                        │                   │
  │ + outbox "prepare" ───────►│ (same transaction)     │                   │
  │                            │◄── relay reads outbox ─┼───────────────────│
  │                            │                        │◄── adds the job ──│
  │                            │                        │─── "prepare" ────►│ check the file
  │                            │◄─ status = processing, 4 renditions, ──────│
  │                            │   4 outbox "transcode" (same transaction)  │
  │                            │                        │─── "transcode" ──►│ claim one rendition
  │                            │◄── heartbeat every 10s ────────────────────│ FFmpeg
  │                            │◄── rendition ready ────────────────────────│ upload the result
  │                            │    480p + 720p ready? video = ready        │
```

**The rule behind everything: Postgres decides, Redis only spreads the work.** A job in the queue is a hint ("have a look at rendition X"). It may arrive late, twice or never, and the result is still right.

## Decisions

### D1. Outbox: never write to two systems in one step
- **Problem:** Save `uploaded`, then add a job to Redis. If Redis is down in between, the video waits forever and nobody knows.
- **What:** In the same transaction as the status change, insert a row into `outbox_events`. A relay in every worker moves those rows to Redis, and tries again until it works.
- **Result:** A job can be sent twice (crash after sending, before marking it as sent), but never zero times. Twice is harmless because of D3.
- **`SKIP LOCKED`:** relays in several workers take *different* rows instead of waiting for each other.
- **Messages carry only an id.** The worker reads the facts from Postgres, so an old message can't bring old facts.

### D2. One job per quality
- **What:** A quick "prepare" job checks the file and creates one `renditions` row and one job per quality.
- **Why:** Four workers can share one video, and a failed 1080p is redone without touching 480p.
- **Cost:** The original is read once per quality. FFmpeg reads it from storage over HTTP, so an 8 GB original never has to fit on the worker's disk.

### D3. Claims, heartbeats and zombies
- **Claim:** one conditional `UPDATE ... WHERE status = 'pending'`. Ten workers may try; one gets the row.
- **Heartbeat:** the worker writes `heartbeat_at` every 10 seconds. After 60 seconds of silence, any other worker takes the job away.
- **Zombie:** a worker that was only frozen wakes up and wants to save. Every claim has a new random `claim_id`, and every write needs the current one, so the zombie's write changes 0 rows and it stops. (The general name is a **fencing token**.)
- **Stuck FFmpeg:** the heartbeat proves the *worker* is alive, not FFmpeg. So FFmpeg is killed if its output doesn't advance for 2 minutes.

### D4. Two kinds of failure
| Kind | Examples | Reaction |
|---|---|---|
| Permanent | damaged file, no video in it, format not allowed | `failed` at once |
| Temporary or unknown | disk full, storage down, worker died | retry after 30s, then 60s; 3 attempts in total |

- A crash counts as an attempt. Otherwise one file that kills workers would kill them forever.
- A normal shutdown (a deploy) does not count: the job is handed back at once.
- **Retries live in Postgres, not in BullMQ**, so crashes and errors share one counter, and it survives the loss of Redis.
- After the last attempt, the video goes to the **dead-letter queue**: `npm run jobs failed` shows it, `npm run jobs retry <videoId>` starts it again.

### D5. Ready means "480p and 720p are done"
- **What:** Those two are `essential`. Extra qualities continue in the background, and if one fails the video stays watchable.
- **Never upscale:** a 720p original gets no 1080p. If no essential quality fits, the versions it does get are essential.

### D6. Lock the video before deciding about it
- **Problem:** 480p and 720p finish at the same moment. Each transaction sees its own row as ready and the other as unfinished. Both decide "not yet", and the video is never ready. This is **write skew**.
- **What:** Both first lock the `videos` row (`SELECT ... FOR UPDATE`). The second one waits, then sees the first one's result.
- **Proof:** without this lock, our test fails.

### D7. Keyframes every 2 seconds, in every quality
A player can only switch quality at a keyframe. Because all qualities have them at the same times, Module 4 can cut HLS segments without encoding again.

### D8. The file comes from a stranger
- Only real container formats and HTTP are allowed, so a playlist disguised as a video can't make FFmpeg open addresses inside our network (**SSRF**).
- GPS position and other metadata are removed from the output.
- Signed URLs are removed from error messages before they are saved.
- FFmpeg runs as a user without special rights.

### D9. The safety net
If Redis loses all its data, the outbox already says "sent". So every worker also looks for waiting work that nobody mentioned for 5 minutes, and asks for it again.

## Changes to earlier decisions
- **ADR 0001 D6:** new transition `uploaded → failed` (the check found an unusable file). Removed `processing → uploaded`: a dead worker is now handled per rendition.
- **ADR 0002 D8:** the upload cleanup stays in the API, because it belongs to the uploads module and already works with several copies.

## Known limits
- **A dead worker's job restarts after about 2 minutes**, not instantly: 60s of silence, then the 30s retry wait, then a free worker. Shorter times risk taking work from slow but healthy workers.
- **First come, first served.** One customer with 100 videos makes everyone else wait. Fair sharing needs users, so not before Module 5.
- **Quality is judged by size and bitrate only.** HDR videos are not converted and may look pale.

## ✏️ Self-check
1. Redis is empty after a crash, but the outbox says every event was sent. Who notices, and how?
2. Why isn't a heartbeat alone enough against a zombie?
3. Why does the relay mark a row as sent *after* sending it, and not before?
4. Why do we lock the `videos` row when only a `renditions` row changes?
5. Why is an unknown error treated as temporary?
