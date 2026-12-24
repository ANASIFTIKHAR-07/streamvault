# Codebase Guide: how StreamVault is organized and how we code it

> Read this when the folder structure feels confusing. It explains **which technology does what**, **where code goes**, and **the recipe we follow for every feature**.

---

## 1. The big picture: 3 programs + 3 services

```
 YOUR CODE (TypeScript)                       INFRASTRUCTURE (Docker, in WSL)
 ─────────────────────                        ─────────────────────────────
 apps/web     React app in the browser  ──┐
                                          │ HTTP
 apps/api     Fastify server  ◄───────────┘ ──────►  Postgres  (state, metadata)
              (control plane)              ──────►  Redis     (job queue)
                                           ──────►  RustFS    (video files, S3 API)
 apps/worker  Background processor ◄── jobs from Redis
              (processing plane: FFmpeg, AI)  ──►  reads/writes Postgres + RustFS
```

- **You write and run** `api`, `worker` and `web` on Windows with Node.
- **Docker runs** Postgres, Redis and RustFS. You never write code *inside* them; you only connect to them.

## 2. Technology map: what each tool is for

| Tool | Job in this project | MERN equivalent you know |
|---|---|---|
| **TypeScript** | JavaScript with types; catches mistakes before running | JavaScript |
| **Fastify** | HTTP server: routes, request handling, logging | Express |
| **Zod** | Validate anything from outside (env vars, request bodies) | Joi / express-validator |
| **PostgreSQL** | Main database: videos, users, renditions, state | MongoDB |
| **Drizzle ORM** | Talk to Postgres from TypeScript; schema + migrations | Mongoose |
| **pg** | Low-level Postgres driver (Drizzle uses it underneath) | MongoDB driver |
| **Redis + ioredis** | Fast in-memory store; backing for the job queue | (none in basic MERN) |
| **BullMQ** | Job queue: spreads the work over the workers | (none) |
| **RustFS + AWS S3 SDK** | Store video files; the same code works with AWS S3 later | Multer + local disk |
| **FFmpeg** | Transcode video into 240p/480p/720p/1080p, package HLS | (none) |
| **React + hls.js** | Creator dashboard + video player with adaptive quality | React |
| **pgvector** *(Module 6)* | Store AI embeddings in Postgres for "search inside video" | (none) |
| **pino** | Structured JSON logs | console.log / morgan |
| **Vitest** | Tests | Jest |
| **Docker Compose** | Start all infrastructure with one command | Installing MongoDB locally |

## 3. Folder structure: now and later

```
streamvault/                      (local folder: D:\secure-video-infra)
├── PLAN.md                       the plan: scope, modules, gates
├── docker-compose.yml            infrastructure definition
├── .env / .env.example           settings (secrets only in .env, never committed)
├── package.json                  workspace root: scripts for the whole project
├── tsconfig.base.json            shared TypeScript settings
│
├── apps/
│   ├── api/                      ── CONTROL PLANE ──
│   │   ├── package.json          the API's own dependencies and scripts
│   │   ├── Dockerfile            multi-stage image build
│   │   ├── test/                 unit + integration tests (run against svi_test)
│   │   └── src/
│   │       ├── server.ts         entry point: start, background cleanup, shutdown
│   │       ├── app.ts            builds the Fastify app (tests use it without a port)
│   │       ├── config.ts         the API's own settings
│   │       ├── rate-limit.ts     how often may someone do something? (counters in Redis)
│   │       ├── health.ts         /health/live and /health/ready
│   │       ├── scripts/          one-off commands (setup-storage.ts, prepare-bucket.ts)
│   │       └── modules/          one folder per feature area
│   │           ├── videos/       routes.ts (its rules are in packages/shared)
│   │           ├── uploads/      routes, service, repository + storage.ts (S3 calls),
│   │           │                 parts.ts (part arithmetic), cleanup-job.ts (timer)
│   │           ├── auth/         sign up, in, out + guard.ts (runs before every protected route)
│   │           ├── access/       who may watch my video?
│   │           ├── playback/     tickets, playlists, keys, progress, events, statistics
│   │           └── ai/           subtitles (vtt.ts), transcript, search, ask, viewer report
│   │
│   ├── worker/                   ── PROCESSING PLANE ──
│   │   └── src/
│   │       ├── worker.ts         entry point: start, shutdown
│   │       ├── handlers.ts       what to do with one job
│   │       ├── media.ts          FFmpeg and ffprobe
│   │       ├── encrypt.ts        locks the segments, a new key every minute
│   │       ├── transcribe.ts     the speech job: audio pieces → words → lines, chunks, chapters
│   │       ├── shapes.ts         words → pieces, lines, chunks (pure, unit tested)
│   │       ├── deepgram.ts       speech to text (Deepgram)
│   │       ├── chapters.ts       asks Gemini for chapters, checks its line numbers
│   │       ├── loops.ts          outbox relay, recovery, housekeeping
│   │       ├── queues.ts         the BullMQ queues
│   │       └── jobs-cli.ts       look at failed jobs, retry them
│   └── web/                      ── REACT FRONT END ── (Vite)
│       ├── src/App.tsx           signed in? then which page? (/, /signin, /watch/<id>)
│       ├── src/http.ts           every call to our API goes through here
│       ├── src/styles.css        the whole look: colours (dark and light), type, layout
│       ├── src/ui/               page frame (Shell), theme switch, icons
│       ├── src/landing/          what a visitor sees first, and the hero demo
│       ├── src/account/          sign in, create an account, "Try the demo"
│       ├── src/library/          your videos, search across them, the upload dialog
│       ├── src/ai/               side panel: chapters, transcript, questions
│       ├── src/watch/            the player page
│       │   ├── WatchPage.tsx     player, title, side panel, owner insights
│       │   ├── PlayerBar.tsx     our controls: chapter timeline, menus, keyboard
│       │   ├── usePlayer.ts      connects hls.js, <video> and the reporter
│       │   ├── Insights.tsx      for the owner: who can watch, statistics, unusual viewing
│       │   └── reporter.ts       position + events, every 10 seconds (no React)
│       └── src/upload/           the upload engine (no page of its own any more)
│           ├── useUploader.ts    connects the engine to React
│           ├── uploader.ts       the engine: parts, pause, resume, retries (no React)
│           ├── api.ts            network calls
│           └── saved.ts          remembers unfinished uploads after a refresh
│
├── infra/nginx/                  ── THE WAY IN ── (ADR 0007, docs/operations/proxy.md)
│   ├── Dockerfile                builds the page, then nginx with it and the config
│   ├── nginx.conf                the frame
│   └── templates/                the real config, filled in from environment variables
│
├── tests/proxy/                  tests through the RUNNING stack: npm run test:proxy
│
├── packages/
│   └── shared/                   code BOTH api and worker need
│       ├── drizzle/              GENERATED SQL migrations (never edit after applying)
│       └── src/
│           ├── index.ts          what other packages may use (nothing else)
│           ├── config.ts, logger.ts, clients.ts
│           ├── db/               schema.ts (tables), index.ts (Drizzle), migrate.ts
│           └── modules/          videos/ (+ access), auth/, devices, keys, processing/, playback/, outbox,
│                                 transcripts/, ai/ (Gemini client, errors), search, questions, viewer-report
├── docs/
│   ├── decisions/                why we chose things (ADRs)
│   ├── architecture/             diagrams + this guide
│   └── benchmarks/               measured numbers
├── eval/                         the AI evaluation: lecture, 20 questions, runner, results
└── tests/                        end-to-end tests across apps
```

**Why `packages/shared`?** The worker also changes video status and reads the same tables. If the schema and state machine lived only inside `api`, the worker would need a copy, and two copies drift apart. One shared package means one source of truth.

## 4. Inside a feature module: three layers

Every feature in `modules/<name>/` has the same three files:

```
modules/videos/
├── routes.ts       HTTP layer:    validate input (Zod) → call service → send response
├── service.ts      Business rules: "can this video go from uploaded to processing?"
└── repository.ts   Data layer:    SQL queries via Drizzle; nothing else touches tables
```

| Layer | Knows about HTTP? | Knows about SQL? | MERN equivalent |
|---|---|---|---|
| `routes.ts` | ✅ yes | ❌ no | Express router + controller |
| `service.ts` | ❌ no | ❌ no | (often mixed into controllers in MERN) |
| `repository.ts` | ❌ no | ✅ yes | Mongoose model calls |

**Why split it like this?** The worker has no HTTP, but it needs the same business rules. Because `service.ts` doesn't know about HTTP, the worker can call it directly. It's also easy to test: business rules are tested without starting a server.

**Module boundary rule (from ADR 0001):** a module never queries another module's tables. `uploads` asks `videos/service.ts` to change a status; it never writes to the `videos` table itself.

## 5. Life of a request (example: `GET /health/ready`)

```
1. Browser/curl → http://localhost:3000/health/ready
2. server.ts       Fastify receives it (route was registered from health.ts)
3. health.ts       runs 3 checks IN PARALLEL, each with a 2s timeout:
                     db.query("SELECT 1")        → Postgres  (via clients.ts)
                     redis.ping()                → Redis
                     s3.send(HeadBucketCommand)  → RustFS
4. health.ts       builds { status, checks } → HTTP 200 (all up) or 503 (any down)
5. logger.ts       Fastify logs the request + response time as JSON
```

## 6. The recipe for every feature

Every feature from now on follows the same steps, in this order:

1. **Schema:** add or change tables in the Drizzle schema, then generate a migration
2. **Repository:** write the queries
3. **Service:** write the business rules, with **unit tests**
4. **Route:** add the HTTP endpoint with **Zod validation** of the input
5. **Integration test:** call the endpoint against the real Docker services
6. **Break it:** cause the failure the gate describes, and fix what breaks
7. **Document:** ADR for any decision, benchmark numbers, learning log

## 7. Things that are different from MERN (common confusion)

| You'll see | Why |
|---|---|
| `import { x } from "./config.js"` in a **`.ts`** file | Modern Node modules (ESM) need the extension of the **compiled** file. TypeScript maps `.js` → `.ts` automatically. |
| No `dotenv` package | Node 22+ loads env files itself: `--env-file=../../.env` in the scripts. |
| `npm run dev:api` from the **root** folder | npm **workspaces**: the root runs scripts inside `apps/api`. Installing: `npm install <pkg> --workspace=@streamvault/api`. |
| No token in `localStorage` | The login is an `HttpOnly` cookie. The browser sends it by itself; our JavaScript never sees it (ADR 0005 D1). |
| `app.register(...)` instead of `app.use(...)` | Fastify's version of Express routers/middleware ("plugins"). |
| SQL tables instead of collections | Postgres has a fixed schema, changed only through **migrations** (versioned schema changes). |
| Two Node processes (api + worker) | ADR 0001 D5: CPU-heavy work must not slow down the API. |
| `wsl docker compose ...` | Docker runs inside Linux (WSL); the `wsl` prefix runs the command there. |

## 8. Daily commands

| What | Command (from `D:\secure-video-infra`) |
|---|---|
| Start infrastructure | `npm run infra:up` |
| Check infrastructure | `npm run infra:ps` |
| Apply migrations + create the bucket (safe to repeat) | `npm run setup` |
| Generate a migration after editing `packages/shared/src/db/schema.ts` | `npm run db:generate` |
| Apply new migrations only | `npm run db:migrate` |
| Rebuild + start everything: nginx on :8080 (page, /api) and :8081 (storage), two API copies | `wsl docker compose up -d --build` |
| Run the API (auto-restarts on save) | `npm run dev:api` |
| Run 4 workers | `wsl docker compose up -d --scale worker=4` |
| Run a worker on Windows (needs FFmpeg) | `npm run dev:worker` |
| Videos that failed, and retry one | `npm run jobs failed`, `npm run jobs retry <videoId>` |
| Run the web page with live reload (http://localhost:5173, /api goes through nginx on :8080) | `npm run dev:web` |
| Type-check everything | `npm run typecheck` |
| Run tests | `npm test` |
| Stop infrastructure | `npm run infra:down` |
| Free RAM at end of day | `wsl --shutdown` |
