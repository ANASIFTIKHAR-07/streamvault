# Secure Video Infrastructure: Project Plan

> **Read this first whenever we get diverted.** This file is the source of truth for what we're building, why, and what "done" means. If a new idea isn't in here, it goes to the [Parking lot](#9-parking-lot) and doesn't get built until the [Change rule](#8-scope-change-rule) says so.

Source: Project 06 from the artifact *"7 Projects That Prove You Can Engineer Software"*.
Started: 2026-12-17

---

## 1. Why we're doing this

| Goal | What it means in practice |
|---|---|
| **Learn** (top priority) | System design, deep backend knowledge, and the current concepts this project contains. Understanding comes before shipping. |
| **Portfolio** | A finished, deeply built project with design notes, benchmarks and a demo that hold up in interviews. |
| **Side income** | Protected video hosting for course creators and coaching institutes. The first paying customer comes after the project is complete. |

Constraints: full-time job, **10–12 hours/week**, **12 weeks**.

## 2. What we're building (one sentence)

A platform where a creator uploads a large premium video once, and the system **processes it, protects it, streams it adaptively, and makes it searchable with AI**.

> The player is the easy part. The hard part is everything before it:
> **upload → transcode → protect → deliver → understand**.

## 3. Scope

### In scope
- Resumable multipart uploads straight to object storage
- Queued transcoding with FFmpeg into a resolution ladder (4+ renditions)
- HLS packaging and adaptive streaming
- Signed playback authorization, encrypted HLS, viewer watermark, device controls
- Playback analytics and watch progress
- AI: subtitles, chapters/topics, timestamped search, video-grounded Q&A, suspicious-playback summaries
- Observability, benchmarks, deployment behind a CDN
- A minimal React UI: creator dashboard (upload, status, list) and viewer player page

### Out of scope (do NOT build during the 12 weeks)
- DASH (HLS only; write a tradeoff note explaining why)
- DRM like Widevine or FairPlay (needs licensing; noted in the threat model as the next level)
- Payments, subscriptions, billing
- Live streaming
- Mobile apps
- Social features: comments, likes, public profiles
- Microservices split, Kubernetes
- Fancy UI or design polish beyond "clean and usable"
- Multi-tenant / white-label features (these come after the first customer)

## 4. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | Node.js + **TypeScript** | Builds on MERN experience; types catch mistakes early |
| Database | **PostgreSQL** | Transactions, state machines, outbox pattern, pgvector; matches current work |
| Queue | **Redis + BullMQ** | Retries, backoff, dead-letter queue built in |
| Object storage | **RustFS** locally, S3-compatible in production | Free locally, same API as S3; replaced MinIO (see Change log) |
| Media | **FFmpeg** | Industry standard for transcoding and packaging |
| Frontend | **React + hls.js** | Kept small on purpose |
| AI | **Deepgram** Nova-3 (speech) + **Gemini** (`gemini-embedding-2`, `gemini-3.5-flash-lite`) + **pgvector** | Chosen by a test on real Urdu-English speech; search lives in the same database |
| Infra | **Docker Compose** locally, CDN in Module 7 | Whole stack starts with one command |

## 5. How we work (the learning loop)

Every module follows the same loop:

1. **Learn:** Claude explains the concept: why the problem exists and how real systems solve it.
2. **Decide:** you answer the design questions first; we review them together and record the result in `docs/decisions/`.
3. **Build:** Claude writes the code and explains it. You focus on system design, schemas and relationships, and review the reasoning.
4. **Break:** cause failures on purpose (kill the network, crash workers, send duplicates) and fix what breaks.
5. **Measure and write:** benchmark the work, record the results, and update the README.

**Weekly time split:** about 3h learning · 1h design note · 5–6h building · 1–2h breaking and writing.

**Rule:** no module is done until you can explain its design without opening the code.

## 6. Curriculum and pass gates

A module is **done only when every gate passes**, backed by evidence: test output, benchmark numbers or a short screen recording.

Legend: 📄 = criterion from the artifact · ➕ = extra gate added for learning

### Module 1: Architecture foundations (Week 1)
**Concepts:** modular monolith vs microservices, control plane vs data plane, state machines in Postgres, migrations

- [x] ➕ `docker compose up` starts the full stack (API, Postgres, Redis, RustFS) with one command. *Evidence 2026-12-18: from empty volumes, all services healthy in 22s; one-shot `setup` job ran migrations + created the bucket; `/health/ready` on :3080 → 200.*
- [x] ➕ Video status state machine (`uploading → uploaded → processing → ready / failed`); a test proves illegal transitions are rejected. *Evidence: 39 tests pass (all 25 status pairs, DB enum rejects bad values, 2 concurrent claims → exactly 1 wins, 10 workers × 20 videos → 1 winner each). Naive read-then-write demo: 10 of 10 workers "won" the same video.*
- [x] 📄 Architecture diagram v1 (`docs/decisions/0001-architecture.md`)
- [x] 📄 Tradeoff note: why a modular monolith, and why Postgres (ADR 0001, D4 + D13; data model in `docs/architecture/data-model.md`)

### Module 2: Large uploads (Weeks 2–3)
**Concepts:** presigned URLs, multipart/resumable uploads, idempotency keys, partial failure

- [x] 📄 **An 8GB upload survives a network cut and resumes without starting over**. *Evidence 2026-12-19: 8 GB (820 parts) from the browser; API and storage cut off the network for 45s at 21%, with a pause and resume during the outage. It continued from part 174 and finished. Read back from storage: all 8,192 MB correct and in order. The API received about 2 MB in total.*
- [x] ➕ File bytes never pass through the API server (proven with logs). *Evidence 2026-12-18: three 400 MB uploads through the Docker stack; the API container received about 0.1 MB for each (container network counters). The API also refuses bodies over 1 MB.*
- [x] ➕ A duplicate "complete upload" request creates exactly one video. *Evidence: 5 simultaneous + 1 later request → all succeed, 1 video. Also tested: crash between the storage join and the Postgres update.*
- [x] ➕ Abandoned uploads are cleaned up automatically. *Evidence: tests for expiry, failed deletion + retry, and cleanup racing with complete; also ran in Docker on a 200 MB upload left half finished (its expiry was moved up by hand).*

### Module 3: Async processing (Weeks 4–5)
**Concepts:** queues, at-least-once delivery, idempotent workers, retries with backoff, dead-letter queues, outbox pattern, FFmpeg

- [x] 📄 **4+ renditions per video** (e.g. 240p / 480p / 720p / 1080p). *Evidence 2026-12-19: a 60s 1080p video through the Docker stack gave all four, each decoded fully without errors; watchable after 71s, complete after 144s.*
- [x] 📄 **Transcoding scales with workers**: throughput measured with 1, 2 and 4 workers and recorded. *Evidence: `docs/benchmarks/0001-transcoding-workers.md`. 2 workers: 1.39×, 4 workers: 1.37×. The limit is this laptop's single physical core, not the design; repeat on real servers in Module 7.*
- [x] ➕ Killing a worker mid-transcode → the job retries and completes with no duplicate or corrupt output. *Evidence: `docker kill` mid-transcode → another worker finished it, 4 rows, all files decode. Also a worker frozen until it lost its job: it woke up and stopped itself.*
- [x] ➕ A broken input file lands in the dead-letter queue instead of retrying forever. *Evidence: a cut-off MP4 failed on the first check and is listed by `npm run jobs failed`.*
- [x] ➕ Redis down during upload completion → the video is still processed once Redis returns (outbox). *Evidence: Redis stopped, upload completed, event waited in the outbox; ready 72s after Redis came back.*

### Module 4: Streaming delivery (Week 6)
**Concepts:** HLS segments and manifests, bitrate ladders, adaptive switching, CDN caching and cache keys

- [x] 📄 HLS playback with visible quality switching when the network is throttled. *Evidence 2026-12-19: one viewing in the browser at 6 → 1 → 8 Mbit/s went 720p → 480p → 240p → 480p → 720p without a stall. Also: a full connection cut, message shown, recovered by itself.*
- [x] 📄 **Playback analytics and watch progress**: reopening a video resumes where the viewer left off. *Evidence: paused at 22.6s, reopened at 22.6s; left the page while playing at 46.5s, saved 46.7s; after watching to the end it starts at 0. Viewers, watch time, stalls and startup are shown under the player. Re-checked 2026-12-24 after the redesign: the new player resumed at 3:14 with "Continuing where you left off"; the numbers moved to the owner's Statistics tab.*
- [x] ➕ Local startup time measured as a baseline. *Evidence: `docs/benchmarks/0002-startup-time.md`. First frame after 134 ms (p50) and 167 ms (p95) locally; 428 ms at 20 Mbit/s.*

### Module 5: Security (Weeks 7–8)
**Concepts:** authentication vs authorization, signed URLs and expiring tokens, HLS AES encryption and key server, watermarking, rate limiting, threat modeling

- [x] 📄 **Signed playback**: expired, forged or other-user tokens are rejected. *Evidence 2026-12-19: unit and HTTP tests for each case; against the Docker stack, a copied ticket got 403 and the shared link 404.*
- [x] 📄 **Viewer watermark** with the viewer's ID. *Evidence: email and id over the picture, moving every 12 seconds, and part of the element that goes full screen. Real full screen still to be checked by hand: the test browser doesn't support it.*
- [x] 📄 **Device controls**: 1 active device per account. *Evidence: a second device took over during playback; the browser stopped after 5 seconds. 10 devices at the same moment: exactly one wins.*
- [x] ➕ Directly downloaded segments are unplayable without the key. *Evidence: ffprobe finds nothing playable in a downloaded segment; the same file opened with the key plays.*
- [x] ➕ Rate limiting on playback and key endpoints. *Evidence: 60 key requests in a row → 40 answered, 20 refused; other viewers not affected.*
- [x] 📄 Threat model written, including what can't be prevented (screen recording). *`docs/architecture/threat-model.md`*

### Module 6: Applied AI (Weeks 9–10)
**Concepts:** speech-to-text, chunking, embeddings, pgvector, hybrid search, grounding and citations

- [x] 📄 Auto-generated subtitles, plus chapters and topic extraction. *Evidence 2026-12-23: a 3:48 lecture uploaded through the Docker stack got 85 subtitle lines shown under the video, and 8 chapters with topics, each starting within 1 s of the true topic start. The job ran beside the qualities; a Gemini overload postponed it once without using up an attempt.*
- [x] 📄 **Timestamped search**: "where are closures explained?" jumps to the right moment. *Evidence: answered at 0:21 (closures start at 0:19); in the page, "explain analyze" jumps to 2:18; results across all your videos link to `/watch/<id>?t=…`. Search's first result was right for 13 of 15 questions.*
- [x] 📄 **Video-grounded Q&A** with timestamp citations; says "not covered" instead of making things up. *Evidence: 15/15 answered at the right moment, 5/5 off-topic questions "not covered"; every citation is a quote our code found in the transcript. Tests show invented quotes and unknown pieces are thrown away.*
- [x] 📄 **Suspicious playback summaries** built from Module 4 analytics. *Evidence: a test viewer with 36 minutes over 3 sessions, two at the same time, was flagged ("watched 9.5 times the video's length · 2 sessions ran at the same time"); the summary was written by Gemini from "Viewer A" and numbers only (a test checks no email or id is sent).*
- [x] ➕ A ~20-question evaluation set with accuracy recorded. *Evidence: `docs/benchmarks/0003-ai-evaluation.md`, `eval/`. **20/20**; caveat: synthetic clean speech, questions written by the lecture's author.*

### Module 7: Production (Weeks 11–12)
**Concepts:** logs, metrics, traces, load testing, bottleneck analysis, cost modeling, deployment

- [x] ➕ **nginx in front of everything** (ADR 0007): page, two API copies, the only public door to storage, segment cache. *Evidence 2026-12-24: `tests/proxy` 27/27 in three runs in a row, including stopping an API copy during playback (0 failed requests) and stopping storage (cached segments still play). 40 requests at once for a new segment reached storage once. The tests found a real bug first (a 504 while a restarted container changed address), fixed with fixed addresses.*
- [ ] ➕ 📄 **Segment cache benchmark on the server**: direct storage vs cold vs warm cache vs mixed; storage requests, hit ratio, P95/P99, CPU, disk I/O, bandwidth (docs/operations/proxy.md)
- [ ] 📄 **< 2s startup time on a CDN**, measured at p50 and p95 on a real deployment
- [ ] 📄 Real benchmarks only: never claim scale you didn't test
- [ ] 📄 Failure demo, final architecture diagram, all tradeoff notes, readable README

### Final gate (end of project)
- [ ] Every module's gates re-run from scratch and passing
- [ ] 📄 **Full demo recorded in one take:** start a huge upload → kill the network → resume → processing moves through workers → search "where are closures explained?" → jump to the timestamp
- [ ] 📄 **Interview test:** explain the hardest tradeoff without opening the code

## 7. Repository layout (planned)

```
secure-video-infra/
├── PLAN.md                 ← this file
├── README.md               ← portfolio-facing write-up (grows each module)
├── docker-compose.yml
├── docs/
│   ├── decisions/          ← one design note per decision (ADR style)
│   ├── architecture/       ← diagrams
│   ├── benchmarks/         ← raw numbers + how they were measured
│   └── learning-log.md     ← what you learned each week, in your own words
├── apps/
│   ├── api/                ← control plane (Node + TS)
│   ├── worker/             ← transcoding + AI workers
│   └── web/                ← React dashboard + player
└── tests/
```

## 8. Scope change rule

When a new idea comes up:
1. Write it in the **Parking lot** below with one line on why it's tempting.
2. Ask: *does it help pass a gate in the current module?* If not, it waits.
3. Anything still parked after the final gate gets reconsidered for "v2 / first customer".

Changing this plan itself (adding or removing a gate, changing the stack) needs a short note in the **Change log** saying what changed and why.

## 9. Parking lot

| Date | Idea | Why it's tempting | Decision |
|---|---|---|---|
| 2026-12-23 | Speaker labels ("Speaker 1, Speaker 2") from Deepgram | Useful for interviews and podcasts | After the final gate |
| 2026-12-23 | Understanding the picture (code on screen, slides) | Some knowledge is only shown, never said | After the final gate; needs a different, costlier kind of AI |
| 2026-12-23 | Groq Whisper as a backup speech provider | Cheaper ($0.11/h) and already has a key | Only if Deepgram becomes a problem; it skipped speech and spelled English in Urdu letters in our test |

## 10. Progress log

| Week | Dates | Module | Gates passed | Notes |
|---|---|---|---|---|
| 1 | 2026-12-17 → 2026-12-18 | Architecture foundations | **4 / 4** ✅ | Setup hurdles: Docker via WSL on D:, MinIO → RustFS, port clashes (5432, 6379). Self-check questions in ADR 0001 still to answer. |
| 2 | 2026-12-18 → 2026-12-19 | Large uploads | **4 / 4** ✅ | Upload API and upload page done, 95 tests pass. In the browser, 1.5 GB survived storage being stopped and then frozen for 38s; 8 GB survived a full network cut. |
| 3 | 2026-12-19 | Async processing | **5 / 5** ✅ | Outbox, one job per quality, heartbeats with claim ids, dead-letter queue. A dead worker's job restarts after about 2 minutes. |
| 4 | 2026-12-19 | Streaming delivery | **3 / 3** ✅ | HLS segments, adaptive player, resume, playback events split by month. Segments are readable by anyone with the address until Module 5. |
| 5 | 2026-12-19 | Security | **6 / 6** ✅ | Cookie login, access per video, signed tickets, a new key every minute, one active device, watermark, rate limits. Open before real customers: verified emails, password reset, who may sign up. |
| 6 | 2026-12-23 | Applied AI | **5 / 5** ✅ | Deepgram + Gemini + pgvector. Subtitles, chapters, hybrid search, answers with checked quotes, viewer report. Evaluation 20/20 on synthetic speech. Open before real customers: Gemini paid tier (the free tier may use prompts), a real Urdu lecture in the evaluation. |

## 11. Change log

| Date | Change | Reason |
|---|---|---|
| 2026-12-17 | Plan created | Kickoff |
| 2026-12-17 | Object storage: MinIO → **RustFS 1.0.7** | MinIO's Docker images are no longer published (pull fails). RustFS is Apache-2.0, S3-compatible, same ports. Code only uses the S3 API, so this is a config-only change. |
| 2026-12-17 | Postgres image: `pgvector/pgvector:pg17` | Includes pgvector now, so Module 6 needs no database migration. |
| 2026-12-17 | Docker Engine inside WSL2 (Ubuntu on D:), not Docker Desktop | Laptop has little C: space and 8 GB RAM; Docker Desktop is too heavy. |
| 2026-12-17 | Host ports: Postgres **5433**, Redis **6380** | Windows already runs Postgres 18 on 5432 and Memurai (Windows Redis) on 6379. |
| 2026-12-17 | WSL idle shutdown disabled (`.wslconfig`) | WSL stopped Ubuntu when idle, taking the containers down. Run `wsl --shutdown` to free RAM when done for the day. |
| 2026-12-18 | New terminal status `expired`; `uploading → failed` removed | An abandoned upload has no file, so it must not reach the retry path `failed → uploaded` (ADR 0002 D6). |
| 2026-12-19 | Shared code moved to `packages/shared` | API and worker need the same schema, state machine and rules. |
| 2026-12-19 | Transition `processing → uploaded` removed, `uploaded → failed` added | Dead workers are handled per rendition; unusable files fail at the check (ADR 0003). |
| 2026-12-19 | HLS segments replace the MP4 renditions | Keeping both would double the storage. Renditions made earlier are processed again by the migration (ADR 0004). |
| 2026-12-19 | One key per **minute** of video instead of one per video | A key can't be taken back, so hand out small pieces (ADR 0005 D4). |
| 2026-12-19 | Every account can upload and watch; no creator/viewer role | Being the owner is a property of a video, not of a person. |
| 2026-12-18 | Claude writes the code; you own the design decisions | Your choice: focus on system design and data modeling. |
| 2026-12-24 | Redesign before going public: landing page, library with thumbnails, watch page with side panel and our own player bar, dark and light themes | It will be shared on LinkedIn and X, where visitors decide in seconds. Done before Module 7's deployment. |
| 2026-12-24 | "Try the demo" creates a 24-hour guest account; operators mark showcase videos that every signed-in account may watch | Keeps every Module 5 rule working (one device, watermark, per-person limits) with no exceptions. Guests can't upload; 5 guests per address per hour, 10 questions per guest per hour, 500 questions per day for the whole site. |
| 2026-12-24 | No "How it's built" page in the app; architecture, decisions and benchmarks go in the README | Your choice: the README is where engineers look, and accurate numbers matter more than a page about them. |
| 2026-12-24 | Module 4 gate "Playback analytics and watch progress" ticked | Missed tick: its evidence was already recorded and the progress log already said 3/3. |
| 2026-12-24 | nginx in front of everything before deploying: the page, two API copies, and the only public way to storage, with a segment cache (ADR 0007) | Your request. One door to protect and to put HTTPS on; the API proven stateless by stopping a copy mid-playback; `proxy_cache_lock` turns many viewers asking for one segment into one storage request. A ChatGPT review was weighed: adopted the cache-status header and soft cache limit; corrected two assumptions (free nginx has only passive health checks; the browser never starts or finishes uploads, so the public storage door is narrower). Latency, CPU and bandwidth comparisons run on the server, not the laptop. |
| 2026-12-23 | The owner chooses the spoken language (Urdu/mixed or English) at upload, changeable later | Speech services can't reliably detect Urdu (ADR 0006 D3). |
| 2026-12-23 | `eval/` folder added to the repository | The evaluation must be repeatable: lecture, questions, runner and results live together. |
| 2026-12-23 | AI providers: Deepgram Nova-3 in Urdu mode for speech, Gemini for embeddings and text | 76-second Urdu-English test: Deepgram kept English words in English letters and missed nothing; both Groq models skipped speech. Costs about $0.26 per audio hour. Not yet tested on English-only speech. |
