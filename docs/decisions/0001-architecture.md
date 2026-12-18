# ADR 0001: System Architecture

- **Status:** Accepted
- **Date:** 2026-12-17
- **Module:** 1 (Architecture foundations)

## Context

We need a system where a creator uploads large videos (up to 8GB+), the system processes them into multiple qualities, protects them, and streams them to viewers. It's built by one developer, alongside a full-time job, in 12 weeks. The design must stay simple enough to finish, but correct under failure (network cuts, crashed workers, duplicate jobs).

## Architecture diagram (v1)

```
                         ┌──────────────── CONTROL PLANE ────────────────┐
                         │                                               │
   ┌─────────┐  metadata │  ┌──────────────┐        ┌──────────────┐     │
   │ Creator │──────────────►│   API        │◄──────►│  PostgreSQL  │     │
   │ browser │◄──────────────│ (Node + TS)  │        │ (state, meta)│     │
   └────┬────┘ signed URLs│  └──────┬───────┘        └──────▲───────┘     │
        │                 │         │ enqueue job           │ status,     │
        │                 │         ▼                       │ progress    │
        │                 │  ┌──────────────┐               │             │
        │                 │  │ Redis+BullMQ │               │             │
        │                 │  │   (queue)    │               │             │
        │                 │  └──────┬───────┘               │             │
        │                 └─────────┼───────────────────────┼─────────────┘
        │                           │ job                   │
        │                 ┌─────────▼───────────────────────┴─────────────┐
        │                 │  PROCESSING PLANE: Worker (separate process)  │
        │                 │  download original → FFmpeg → upload outputs  │
        │                 └─────────┬───────────────────────▲─────────────┘
        │                           │                       │
        │   DATA PLANE              ▼                       │
        │  chunks (direct)  ┌───────────────────────────────┴──┐
        └──────────────────►│     Object storage (RustFS / S3)  │
                            │  originals/  renditions/  hls/    │
   ┌─────────┐   segments   └──────────────────┬───────────────┘
   │ Viewer  │◄───────────── CDN ◄─────────────┘
   └─────────┘
```

## Upload → playback flow

| # | Step | Plane | Video status after |
|---|---|---|---|
| 1 | Browser → API: create upload (filename, size, type). API inserts a video row and starts an S3 multipart upload. Returns `videoId` + `uploadId`. | Control | `uploading` |
| 2 | Browser → API: request signed URLs for chunks. | Control | |
| 3 | Browser → S3 directly: upload chunks (~10MB each, 3–4 in parallel). Upload progress = chunks done / total. | Data | |
| 4 | On network failure: browser asks which chunks S3 already has, and uploads only the missing ones (resume). | Control + Data | |
| 5 | Browser → API: complete upload. API tells S3 to join the parts, then enqueues a processing job. | Control | `uploaded` |
| 6 | Worker takes the job and claims the video with a conditional update. | Processing | `processing` |
| 7 | Worker downloads the original, runs FFmpeg per rendition, uploads outputs, writes progress to Postgres. | Processing + Data | |
| 8 | Essential renditions done. | Processing | `ready` |
| 9 | Viewer: API authorizes and returns a playback URL; segments stream from the CDN/S3. | Control → Data | |

## Decisions

### D1. Separate control plane and data plane
- **What:** The API only handles permissions and metadata. File bytes go directly between the browser and object storage via presigned URLs.
- **Why:** Sending GBs through Node ties up connections and memory for minutes, makes us scale API servers just for bandwidth, and lets slow uploads hurt every other request.

### D2. Multipart, resumable uploads
- **What:** Files are split into ~10MB chunks uploaded in parallel. On failure, only missing chunks are re-sent.
- **Why:** An 8GB upload over a home connection *will* hit network failures. Restarting from zero is unacceptable.

### D3. Processing starts only after the upload completes
- **What:** The job is enqueued only when the upload is complete and joined.
- **Why:** Many MP4s store their index (`moov` atom) at the end of the file, so FFmpeg can't read a partial file reliably. We also need to know the file is complete before spending CPU on it. Upload and processing have separate progress indicators.

### D4. Modular monolith
- **What:** One API codebase split into modules (`auth`, `videos`, `uploads`, `playback`) with strict boundaries. Modules talk through exported functions, never by querying each other's tables.
- **Why:** Microservices solve organizational scaling (many teams) and add network failures, distributed transactions and operational overhead. For one developer that's pure cost. Clear module boundaries keep the option to split later.

### D5. Worker runs as a separate process
- **What:** Same codebase, separate deployable process for transcoding and AI jobs.
- **Why:** The API is I/O-bound and latency-sensitive; the worker is CPU-bound and long-running. Separating them gives:
  1. **Resource isolation:** a transcode using every CPU core doesn't slow down the API.
  2. **Failure isolation:** a worker running out of memory doesn't take the API down.
  3. **Independent scaling:** e.g. 10 workers, 2 API instances.
  4. **Independent deploys:** deploying the API doesn't kill running transcodes.

### D6. Video lifecycle as a state machine
- **What:** A single `status` column with explicit allowed transitions:

  ```
  uploading ──► uploaded ──► processing ──► ready
      │            ▲             │
      ▼            │ (retry)     ▼
   expired         └────────── failed
  ```

  | From | To | When |
  |---|---|---|
  | `uploading` | `uploaded` | Upload completed and joined |
  | `uploading` | `expired` | Upload abandoned or rejected; no file exists, so this is final (changed in ADR 0002 D6) |
  | `uploaded` | `processing` | Worker claims the job |
  | `processing` | `ready` | Essential renditions done |
  | `processing` | `failed` | Permanent failure, or retries exhausted |
  | `processing` | `uploaded` | Worker heartbeat lost (stuck job recovery, Module 3) |
  | `failed` | `uploaded` | Manual retry (original is still in storage, no re-upload) |

  Every other transition is illegal and must be rejected.
- **Why:** Boolean flags (`is_uploaded`, `is_processing`, ...) allow nonsense combinations. One status with explicit transitions makes illegal states impossible.

### D7. Atomic transitions with conditional updates
- **What:** Status changes use a single statement that checks and changes at once:
  ```sql
  UPDATE videos SET status = 'processing', updated_at = now()
  WHERE id = $1 AND status = 'uploaded'
  RETURNING id;
  ```
  0 rows returned means someone else already moved it, so back off.
- **Why:** "Read status in code, then update" has a race condition: two workers can both see `uploaded` and both start. The database does the check and the change atomically.

### D8. Idempotent workers (assume every job can arrive twice)
- **What:** Two layers of protection: the queue gives a job to one worker most of the time, and the conditional update (D7) is the real lock. A worker that loses the claim acknowledges the job and does nothing. Outputs go to deterministic paths, so redoing work overwrites safely.
- **Why:** BullMQ guarantees **at-least-once** delivery, not exactly-once. A worker that freezes can have its job handed to another worker while it's still running.

### D9. Renditions tracked separately (checkpointing)
- **What:** A `renditions` table, one row per quality per video: `pending → processing → ready | failed`. A retry only redoes failed renditions. We don't resume halfway through a single FFmpeg run.
- **Why:** Retrying a whole video because one quality failed wastes CPU. One rendition is the right checkpoint size: resuming inside an FFmpeg run is complex and saves little.

### D10. Graceful degradation on partial failure
- **What:** A video becomes `ready` once its essential renditions are done (e.g. 480p + 720p). Higher qualities keep retrying in the background; a permanent failure is recorded on that rendition, and the video stays `ready`.
- **Why:** Viewers can watch sooner, and one failed quality doesn't block the whole video.
- **Rule:** never upscale. Only produce renditions at or below the source resolution.

### D11. Two kinds of failure
- **What:**
  - **Temporary** (worker crash, network blip, timeout): automatic retry with growing delay, max 3 attempts.
  - **Permanent** (corrupt file, unsupported format): no retry; mark `failed` with a reason.
- **Why:** Retrying a broken file wastes CPU forever. Retrying a network blip usually succeeds.

### D12. Soft delete with `deleted_at`
- **What:** Deleting sets a `deleted_at` timestamp. Queries filter `deleted_at IS NULL`. A cleanup job later removes the video's files from storage.
- **Why:** A video can be deleted in any status, so deletion is a separate question from processing status. Keeping the row preserves history; the cleanup job controls storage cost.

### D13. PostgreSQL + Drizzle ORM, running in Docker
- **What:** Postgres is the source of truth for all state. TypeScript talks to it through Drizzle. Postgres runs in Docker Compose (on port `5433` if the local install uses `5432`).
- **Why Postgres:** transactions, conditional updates, row locks, the outbox pattern (Module 3) and pgvector for AI search (Module 6), all in one database the developer already knows.
- **Why Drizzle:** SQL-like syntax (we learn real SQL while getting types), clean conditional updates with `.returning()`, generated migrations, and raw SQL when needed. Prisma hides the SQL concepts this project exists to teach.
- **Why Docker:** anyone can start the whole stack with one command, with the same versions everywhere.

## Consequences

- ✅ API stays fast regardless of upload size or transcode load.
- ✅ Duplicate jobs, crashed workers and network cuts are handled by design, not luck.
- ⚠️ More moving parts than a simple "upload to server" app (queue, object storage, worker), but each one has a clear job.
- ⚠️ Correctness depends on discipline: every status change must go through the conditional-update function, never a plain `UPDATE`.

## Deferred to later modules
- Outbox pattern so jobs aren't lost if Redis is down (Module 3)
- Worker heartbeats and stuck-job recovery (Module 3)
- HLS packaging and CDN (Module 4)
- Signed playback, encryption, watermarking (Module 5)

---

## ✏️ Self-check (answer without looking above)

Answer these out loud or in `docs/learning-log.md`. If you can't, re-read that decision.

1. Why don't file bytes go through the API? Give two reasons.
2. Why can't the worker start transcoding before the upload finishes?
3. The queue already gives each job to one worker. Why do we still need the conditional update?
4. Give 3 of the 4 reasons the worker is a separate process.
5. Why `deleted_at` instead of a `deleted` status?
6. A source video is 720p. Which renditions do we produce, and why?
