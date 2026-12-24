# Data Model: tables, relationships and why

> The whole database, planned up front, so you can see how the pieces connect before we build them. Each table is **built only in the module that needs it** (scope rule), but designing them together now stops us from painting ourselves into a corner.

---

## 1. Where data lives (the most important rule)

| Store | Holds | If it's lost… |
|---|---|---|
| **PostgreSQL** | Who owns what, what state everything is in, every fact we must never get wrong | ❌ Disaster. **Postgres is the source of truth.** |
| **Object storage (RustFS/S3)** | The bytes: original videos, renditions, HLS segments | Bad, but we know exactly which files should exist (Postgres says so) |
| **Redis** | Temporary: the job queue, rate-limit counters | ✅ Recoverable. Rebuild from Postgres (outbox pattern, Module 3) |

**Rule:** if two stores disagree, **Postgres wins**. Redis and storage follow what Postgres says.

**Storage keys are derived, not stored.** A video's files always live at predictable paths built from its ID:
```
videos/{videoId}/original
videos/{videoId}/hls/{quality}/{outputId}/index.m3u8
videos/{videoId}/hls/{quality}/{outputId}/seg_00000.ts
```
`outputId` is the winning attempt's id, from `renditions.output_id` (ADR 0004 D3).

We don't store these paths in a column: anything that can be calculated from the `id` would just be a second copy that might drift.

---

## 2. Entity-relationship diagram (full plan)

```
                              ┌──────────────────┐
                              │      users       │  (Module 5: DONE)
                              │──────────────────│
                              │ id          PK   │
                              │ email    UNIQUE  │
                              │ password_hash    │
                              │ created_at       │  1 ─── N login_sessions (token_hash)
                              └──┬───────┬────┬──┘
                   owns 1 ─── N  │       │    │ 1 ─── 1
                                 │       │    └────────────────► active_devices  (Mod 5: DONE)
                                 │       │                       user_id PK/FK, login_id FK, last_seen_at
                                 │       │ N ─── M  (may watch)
                                 │       └──────────► video_access (Module 5: DONE)
                                 │                    user_id FK ┐ composite PK
                                 ▼                    video_id FK┘
┌───────────────────┐  1 ── 1  ┌─────────────────────────┐
│  upload_sessions  │◄─────────│         videos          │  (Module 1: DONE)
│  (Module 2: DONE) │          │─────────────────────────│
│ video_id  PK/FK   │          │ id                PK    │
│ s3_upload_id      │          │ owner_id          FK    │
│ part_size_bytes   │          │ title                   │
│ total_parts       │          │ original_filename       │
│ expires_at        │          │ content_type            │
│ completed_at      │          │ size_bytes    BIGINT    │
│ aborted_at        │          │ status    video_status  │
│ purged_at         │          │ failure_reason          │
└───────────────────┘          │ status_changed_at       │
                               │ created_at / updated_at │
                               │ deleted_at   (soft del) │
                               └──┬──────┬──────┬────┬───┘
                    1 ─── N       │      │      │    │       1 ─── N
     renditions (Mod 3: DONE) ◄───┘      │      │    └──────► video_keys (Module 5: DONE)
     id PK, video_id FK, essential,      │      │             video_id FK + key_number: PK, encrypted_key
     quality, width, height,             │      │
     bitrate_kbps, status, claim_id,     │      │ 1 ─── N
     heartbeat_at, attempts, error       │      └───────────► transcript_segments (Module 6)
     UNIQUE(video_id, quality)           │                    id PK, video_id FK, start_ms, end_ms,
                                         │                    text, embedding VECTOR
                    1 ─── N              │
     chapters (Module 6)    ◄────────────┘
     id PK, video_id FK, start_ms, title, summary

 ── watching (Module 4: DONE) ─────────────────────────────────────────────────────────
     watch_progress                          playback_events (append-only, high volume)
     viewer_id   ┐ composite PK              session_id, seq, occurred_at: composite PK
     video_id FK ┘                           video_id, viewer_id, type,
     position_ms, updated_at                 position_ms, value
     (viewer_id → users)                     PARTITIONED BY month of occurred_at

 ── reliability (Module 3: DONE) ──────────────────────────────────────────────────────
     outbox_events
     id BIGSERIAL PK, topic, subject_id, available_at, created_at, published_at
```

### Relationship cheat sheet

| Relationship | Type | How it's modeled | Plain English |
|---|---|---|---|
| users → videos | **1 : N** | `videos.owner_id` FK | A creator owns many videos |
| videos → upload_sessions | **1 : 1** | `upload_sessions.video_id` is both PK and FK | Each video has at most one upload in progress |
| videos → renditions | **1 : N** | `renditions.video_id` FK + `UNIQUE(video_id, quality)` | One video, many qualities, never two 720p rows |
| users ↔ videos (access) | **N : M** | link table `video_access` with composite PK | Many viewers can watch a video; a viewer can watch many videos |
| users ↔ videos (progress) | **N : M with data** | `watch_progress` with composite PK + `position_ms` | "This viewer is 12:34 into this video" |
| videos → video_keys | **1 : N** | composite PK `(video_id, key_number)` | A new key for every minute of video |
| users → login_sessions | **1 : N** | `login_sessions.user_id` FK | One row per signed-in browser |
| users → active_devices | **1 : 1** | `active_devices.user_id` is PK | The "1 active device per account" rule, enforced by the database |
| videos → transcript_segments | **1 : N** | `transcript_segments.video_id` FK | A video's transcript is split into searchable chunks |

**Pattern to notice:** a 1:1 relationship is just a 1:N where the **foreign key is also the primary key**, so a second row is impossible. And an N:M relationship always needs a **link table** in SQL. (In MongoDB you'd embed an array; in Postgres arrays of IDs can't have foreign keys.)

---

## 3. Design decisions, explained

### D1. UUID primary keys
- **Why not `1, 2, 3`?** Sequential IDs leak information: `/videos/41` invites guessing `/videos/42`, and they reveal how many videos exist. UUIDs can also be created anywhere (app, worker) without asking the database.
- **Tradeoff:** random UUIDs (v4) are scattered, which makes the index slightly less efficient than sequential ones. At our scale that's irrelevant. (Newer time-ordered UUIDv7 fixes it; Postgres 18 can generate them natively, and we're on 17.)
- **Exceptions:** `outbox_events` uses `BIGSERIAL`: it never appears in a URL, so a compact, ordered number fits better. `playback_events` has no id column at all; `(session_id, seq)` already identifies an event, *and* recognises one that was sent twice.

### D2. Renditions get their own table instead of a JSON column on `videos`
Tempting shortcut: `videos.renditions = {"720p": "ready", "1080p": "failed"}`.
Why that breaks: two workers finish 480p and 720p at the same moment. Each reads the JSON, changes its own part, and writes it back. **The second write erases the first.** This is the **lost update** problem. With one row per rendition, each worker updates only its own row, so nothing is overwritten. It's also what makes per-rendition retries (checkpointing, ADR D9) possible.

### D3. Status as a Postgres enum
The database itself rejects `'procesing'` (typo). Allowed *transitions* are enforced in code (the state machine) plus the conditional `UPDATE`, because enums only restrict *values*, not *moves between values*.

### D4. `size_bytes` is `BIGINT`
Postgres `INTEGER` maxes out at 2,147,483,647 bytes, about **2.1 GB**. Our 8 GB gate video would overflow it. `BIGINT` goes to about 9.2 million terabytes.

### D5. Timestamps are `timestamptz`, set by the database
`timestamptz` stores an exact moment in time (UTC internally). Plain `timestamp` has no time zone, which causes bugs the day the server's zone differs from the developer's.

### D6. Foreign keys are NOT indexed automatically in Postgres
A common surprise: Postgres indexes primary keys and unique columns, **not foreign keys**. A query like "all renditions of video X" scans the whole table unless we add an index on `renditions.video_id`. **Rule: every FK we query by gets an index.**

### D7. Partial index for the worker's hot query
Workers and cleanup jobs constantly ask "which videos are in status X?" but never care about deleted ones:
```sql
CREATE INDEX videos_status_active_idx ON videos (status) WHERE deleted_at IS NULL;
```
A **partial index** only contains the rows matching the `WHERE`, so it's smaller and faster than indexing everything.

### D8. Mutable state vs append-only history
- `watch_progress`: **one row per (viewer, video), overwritten** ("where are they now?"). Small, always current.
- `playback_events`: **a new row for every event, never changed** ("what happened, in order?"). Huge, used for analytics and fraud summaries.
Same domain, two shapes, because they answer different questions. Append-only tables also often skip foreign keys on purpose: checking an FK on every one of millions of inserts costs time, and an event log should accept the event even if the video was later deleted.

### D9. Soft delete + `ON DELETE` behavior
Videos are soft-deleted (`deleted_at`), so their child rows stay. When the cleanup job later *hard*-deletes a video, its renditions, segments and chapters go with it (`ON DELETE CASCADE`). They have no meaning without the video.

### D10. `owner_id` arrives in Module 5, not now
We don't have users until Module 5 (authentication). Adding a foreign key to a table that doesn't exist isn't possible, and building auth now would break our scope rule. When Module 5 adds `users`, a migration adds `videos.owner_id`. (Done in migration 0004, in three steps: add the column empty, fill it, make it required. Adding a required column to a table with rows fails.) This is exactly what migrations are for: **the schema grows as the product grows.**

---

## 4. The tables built so far

### `videos` (Module 1)

```sql
CREATE TYPE video_status AS ENUM ('uploading', 'uploaded', 'processing', 'ready', 'failed');
-- 'expired' was added by the Module 2 migration

CREATE TABLE videos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title              text        NOT NULL,
  original_filename  text        NOT NULL,
  content_type       text        NOT NULL,
  size_bytes         bigint      NOT NULL CHECK (size_bytes > 0),
  status             video_status NOT NULL DEFAULT 'uploading',
  failure_reason     text,
  status_changed_at  timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz
);

CREATE INDEX videos_status_active_idx ON videos (status) WHERE deleted_at IS NULL;
```

(Drizzle generates this SQL from `apps/api/src/db/schema.ts`. The generated migration lives in `apps/api/drizzle/`.)

### `upload_sessions` (Module 2)

```sql
CREATE TABLE upload_sessions (
  video_id         uuid PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  s3_upload_id     text,                  -- NULL until storage has answered
  part_size_bytes  bigint      NOT NULL CHECK (part_size_bytes > 0),
  total_parts      integer     NOT NULL CHECK (total_parts BETWEEN 1 AND 10000),
  expires_at       timestamptz NOT NULL,  -- pushed forward on every activity
  created_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  aborted_at       timestamptz,
  purged_at        timestamptz,           -- storage confirmed the parts are gone
  CHECK (completed_at IS NULL OR aborted_at IS NULL)
);

CREATE INDEX upload_sessions_unfinished_idx ON upload_sessions (expires_at)
  WHERE completed_at IS NULL AND purged_at IS NULL;
```

What to notice:
- **The primary key is also the foreign key.** That alone makes it 1:1: a second session for the same video is impossible.
- **Why not put these columns on `videos`?** They only matter while uploading. Every later query on `videos` would carry six dead columns.
- **A `CHECK` can protect a rule across columns:** a session can't be both completed and aborted, whatever the code does.
- **Timestamps instead of flags:** `purged_at` answers "is it done?" *and* "when?", for the same cost as a boolean.
- **The partial index stays small:** finished uploads drop out of it, so the cleanup query stays fast with a million old videos.
- **There is no `upload_parts` table:** storage knows which parts arrived; a copy here could only drift (ADR 0002 D2).

### `renditions` (Module 3)

```sql
CREATE TABLE renditions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id          uuid    NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  quality           text    NOT NULL,          -- '720p'
  width, height, bitrate_kbps  integer NOT NULL, -- the plan
  essential         boolean NOT NULL,          -- must be done before the video is ready
  status            rendition_status NOT NULL DEFAULT 'pending',
  attempts          integer NOT NULL DEFAULT 0,
  claim_id          uuid,                      -- who may save results right now
  heartbeat_at      timestamptz,               -- last sign of life
  progress_percent  integer NOT NULL DEFAULT 0,
  size_bytes        bigint,
  error             text,
  created_at, started_at, finished_at  timestamptz,
  UNIQUE (video_id, quality),
  CHECK ((status = 'processing') = (claim_id IS NOT NULL AND heartbeat_at IS NOT NULL))
);
CREATE INDEX ... ON renditions (heartbeat_at) WHERE status = 'processing';
CREATE INDEX ... ON renditions (created_at)   WHERE status = 'pending';
```

What to notice:
- **`UNIQUE (video_id, quality)` does three jobs:** no duplicate 720p, safe to run the plan twice, and (because `video_id` comes first) it's also the index for "all renditions of video X".
- **The `CHECK` ties columns together:** a row can't be `processing` without an owner, or have an owner while it's finished.
- **`quality` is text, `status` is an enum.** New qualities are expected (1440p), and text needs no migration. A new status changes the logic, so there a migration is welcome.

### `outbox_events` (Module 3)

```sql
CREATE TABLE outbox_events (
  id            bigserial PRIMARY KEY,
  topic         text        NOT NULL,   -- prepare | transcode | dead_letter
  subject_id    uuid        NOT NULL,   -- a video or a rendition
  available_at  timestamptz NOT NULL DEFAULT now(),  -- in the future = delayed retry
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
CREATE INDEX ... ON outbox_events (available_at) WHERE published_at IS NULL;
CREATE INDEX ... ON outbox_events (subject_id, topic);
```

No foreign key, because `subject_id` points at different tables. It's a message, not a relationship.

### `watch_progress` (Module 4)

```sql
CREATE TABLE watch_progress (
  viewer_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id     uuid        NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position_ms  integer     NOT NULL CHECK (position_ms >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (viewer_id, video_id)
);
CREATE INDEX ... ON watch_progress (video_id);
```

- **Saving is an UPSERT:** `INSERT ... ON CONFLICT DO UPDATE`. One statement, so two saves at once can't create two rows.
- **The order of the key matters.** With `viewer_id` first, the same index also answers "everything this viewer has started" (a "continue watching" row). It can't answer "everyone who watched this video", hence the second index.

### `playback_events` (Module 4)

```sql
CREATE TABLE playback_events (
  session_id   uuid        NOT NULL,   -- one opening of the player
  seq          integer     NOT NULL,   -- 1, 2, 3 ... in that session
  occurred_at  timestamptz NOT NULL,
  video_id     uuid        NOT NULL,   -- no foreign keys, on purpose (D8)
  viewer_id    uuid        NOT NULL,
  type         text        NOT NULL,   -- start, play, pause, seek, quality, stall, watched ...
  position_ms  integer     NOT NULL,
  value        integer,                -- milliseconds, or the new height for 'quality'
  PRIMARY KEY (session_id, seq, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE TABLE playback_events_2026_12 PARTITION OF playback_events
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');   -- one per month, made by the worker
CREATE INDEX ... ON playback_events (video_id, occurred_at);
```

- **You query one table, Postgres stores many.** With `WHERE occurred_at > ...` it opens only the months it needs.
- **Deleting an old month is `DROP TABLE`:** instant, while `DELETE` would work through millions of rows.
- **`occurred_at` is in the primary key only because Postgres demands it:** each monthly table checks uniqueness by itself.

New on `renditions`: `output_id` (the valid folder), `peak_bps`, `average_bps`, `codecs`. A `CHECK` makes sure a `ready` row has all of them, because the player can't start without.

### Accounts and security (Module 5)

```sql
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash  text NOT NULL,               -- scrypt with its own salt
  created_at     timestamptz NOT NULL DEFAULT now(),
  is_guest       boolean NOT NULL DEFAULT false,   -- "Try the demo" (added before Module 7)
  expires_at     timestamptz,                      -- guests only: deleted after 24 hours
  CHECK (is_guest = (expires_at IS NOT NULL))
);
CREATE INDEX users_guest_expiry_idx ON users (expires_at) WHERE is_guest;

CREATE TABLE login_sessions (                 -- one per signed-in browser
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,           -- the cookie itself is never stored
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE TABLE active_devices (
  user_id       uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  login_id      uuid NOT NULL REFERENCES login_sessions(id) ON DELETE CASCADE,
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE video_access (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id    uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, video_id)
);

CREATE TABLE video_keys (
  video_id       uuid    NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  key_number     integer NOT NULL,            -- 0 = the first minute
  encrypted_key  bytea   NOT NULL CHECK (octet_length(encrypted_key) = 44),
  PRIMARY KEY (video_id, key_number)
);
```

**Guest accounts.** A guest is a real account with a random email (`guest-<8 hex>@guest.invalid`) and a random password nobody knows, so every rule built for accounts (one device, watermark, per-person limits) works for demo visitors with no exceptions. A guest can't upload, can't sign in with a password, and can't be invited to a private video. The worker's housekeeping deletes expired guests; `ON DELETE CASCADE` removes their logins, progress and events with them. A login is refused the moment its guest expires, even before housekeeping runs.

**Showcase videos.** `videos.showcase boolean NOT NULL DEFAULT false`, with `videos_showcase_idx ON videos (created_at) WHERE showcase AND deleted_at IS NULL`. Every signed-in account, guests included, may watch, search and ask about a showcase video, as a viewer. Only the operator sets it (`npm run jobs showcase <videoId>`), never the owner through the API, because it makes a video visible to everyone. One flag instead of a `video_access` row per guest: guests come and go by the hundred, the demo videos don't.

What to notice:
- **A business rule as a primary key:** "one active device" can't be broken by a bug in our code, because `active_devices` can't hold two rows for one user.
- **Access is a row, not a flag.** Giving access is an `INSERT`, taking it away a `DELETE`, and "since when?" comes for free.
- **Two indexes on a link table:** the key `(user_id, video_id)` answers "what may Sara watch?". The other direction, "who may watch this?", needs its own index on `video_id`.
- **The `CHECK` on 44 bytes** is a safety net: a key that someone forgot to encrypt has 16 bytes and is refused.
- **Different `ON DELETE` on purpose:** deleting a user removes logins and access, but a user who still owns videos can't be deleted. Videos must never vanish as a side effect.
- **No `role` column.** You're the owner of a video, not "an owner".

New on `videos` (Module 3): `duration_ms`, `width`, `height` (found by the file check) and `prepare_attempts`.

### What is said in a video (Module 6, ADR 0006)

```sql
CREATE EXTENSION vector;                      -- pgvector: vectors and their indexes

CREATE TABLE transcripts (                    -- the job: one per video, beside its renditions
  video_id     uuid PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  language     text NOT NULL CHECK (language IN ('ur','en')),   -- chosen by the owner
  status       rendition_status NOT NULL DEFAULT 'pending',
  stage        text,                          -- transcribing | indexing | chapters
  attempts     integer NOT NULL DEFAULT 0,
  claim_id     uuid, heartbeat_at timestamptz, -- the same claim rules as renditions
  provider     text, word_count integer, error text,
  created_at   timestamptz NOT NULL DEFAULT now(), started_at timestamptz, finished_at timestamptz
);

CREATE TABLE transcript_lines (               -- subtitles: 2–7 seconds each
  video_id  uuid    NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  line_no   integer NOT NULL,
  start_ms  integer NOT NULL, end_ms integer NOT NULL CHECK (end_ms >= start_ms),
  text      text    NOT NULL,
  PRIMARY KEY (video_id, line_no)
);

CREATE TABLE transcript_chunks (              -- search: ~45 seconds each
  video_id      uuid    NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  chunk_no      integer NOT NULL,
  first_line    integer NOT NULL, last_line integer NOT NULL,   -- which lines it holds
  start_ms      integer NOT NULL, end_ms integer NOT NULL,
  language      text    NOT NULL,
  text          text    NOT NULL,
  search_words  tsvector GENERATED ALWAYS AS (to_tsvector(
                  CASE WHEN language = 'en' THEN 'english'::regconfig ELSE 'simple'::regconfig END, text)) STORED,
  embedding     vector(768) NOT NULL,         -- its meaning, as 768 numbers (length 1)
  PRIMARY KEY (video_id, chunk_no)
);
CREATE INDEX ON transcript_chunks USING gin (search_words);
CREATE INDEX ON transcript_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE chapters (
  video_id    uuid    NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  chapter_no  integer NOT NULL,
  start_ms    integer NOT NULL, end_ms integer NOT NULL,
  title       text NOT NULL, summary text NOT NULL,
  topics      text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (video_id, chapter_no)
);
```
Plus `videos.spoken_language` (default `'ur'`).

What to notice:
- **Two sizes of the same text, because two readers need different things.** Subtitles need short lines; search needs pieces long enough to carry meaning. Chunks point at their lines (`first_line`, `last_line`), so a quote found in a chunk leads to an exact second.
- **A generated column** keeps `search_words` in step with `text` without any code: Postgres computes it on every insert. The dictionary depends on the language, because "rendering" should match "render" in English, while Urdu has no dictionary and is matched word for word.
- **Two indexes, two kinds of search:** GIN finds rows containing given words; HNSW finds the nearest vectors without comparing against every row. Both live next to the access tables, so one SQL query checks access and searches.
- **What is NOT in Postgres:** Deepgram's raw answer (every word with its time). It's in storage, one file per piece of audio, so it can be rebuilt into lines and chunks without paying again.
- **The job is a table row like a rendition,** so it reuses everything Module 3 built: claims, heartbeats, recovery, retries, the outbox.

## 5. How this schema scales

Scalable means: **more load is handled by adding machines, not by redesigning tables.** These are the choices that make it possible:

| Choice | What it prevents as we grow |
|---|---|
| **One row per unit of work** (`renditions`, not a JSON column) | Workers overwriting or waiting for each other |
| **Claim with one conditional `UPDATE`** | Needing a central "manager" that hands out work, and can die |
| **`SKIP LOCKED` in the outbox** | Workers standing in line for the same rows |
| **Partial indexes** on unfinished rows only | The "what's next?" query getting slower with every finished video. With 10 million renditions and 50 waiting, the index holds 50 rows |
| **Files in storage, only facts in Postgres** | A database of terabytes |
| **Progress written every 10s, not on every change** | Thousands of useless writes per minute |
| **Old outbox rows deleted after 7 days** | A table that only ever grows |
| **Events split by month** | Slow deletes, and queries reading years of history |
| **Position and events sent together every 10s** | 1,000 viewers causing 1,000 writes per second; it's about 100 |
| **No process keeps state in memory** | Being stuck with one API and one worker |

**What would break first?** Not these tables, but the CPU for FFmpeg: add workers. Much later, the statistics: they read the raw events, so with millions of views we'd add a table with totals per day.

## 6. Build order

| Module | Tables added |
|---|---|
| 1 ✅ | `videos` |
| 2 ✅ | `upload_sessions`; `expired` status |
| 3 ✅ | `renditions`, `outbox_events`; file facts on `videos` |
| 4 ✅ | `watch_progress`, `playback_events` (by month); output facts on `renditions` |
| 6 ✅ | `transcripts`, `transcript_lines`, `transcript_chunks`, `chapters`; `videos.spoken_language` |
| 5 ✅ | `users`, `login_sessions`, `video_access`, `active_devices`, `video_keys`; `videos.owner_id` |
| 6 | `transcript_segments`, `chapters` |

The plan can change as we learn. Any change gets a note in the PLAN.md change log.
