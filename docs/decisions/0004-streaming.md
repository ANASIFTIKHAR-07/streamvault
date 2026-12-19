# ADR 0004: Streaming and Watching

- **Status:** Accepted
- **Date:** 2026-12-19
- **Module:** 4 (Streaming delivery)
- **Builds on:** ADR 0003 D3 (claim ids) and D7 (keyframes every 2 seconds)

## The flow

```
 Browser (hls.js)                     API                 Postgres          Storage (later: CDN)
  │ GET master.m3u8 ─────────────────►│ ready renditions? ─►│                    │
  │◄── "480p, 720p are here" ─────────│◄────────────────────│                    │
  │ GET 480p/index.m3u8, seg_00000.ts ──────────────────────────────────────────►│
  │◄─────────────────────────────── video data ──────────────────────────────────│
  │ measure: how fast was that? how much is buffered? → choose the next quality  │
  │                                   │                     │                    │
  │ every 10s: position + events ────►│ one transaction ───►│ watch_progress     │
  │                                   │                     │ playback_events    │
```

**The API never touches video data.** It answers small questions; storage (later a CDN) does the heavy lifting. The same idea as uploads, in the other direction.

## Decisions

### D1. The player chooses the quality, not the server
- **Why:** Only the player knows how fast the last segment arrived and how many seconds are buffered. The server sends segments from storage or a CDN, so it doesn't even see the downloads.
- **Scales because** every viewer brings their own decision-maker.
- **What we must supply:** the bitrate of every quality, measured from the real segments. The **peak** matters most: with only the average, an action scene would make the player stall.

### D2. Segments of 6 seconds, cut while encoding
- **Short segments** react faster to a slow connection. **Long ones** mean fewer files. Six is the usual middle, and a multiple of our 2-second keyframes, so all qualities are cut at the same moments.
- Segments **replace** the MP4. Keeping both would double the storage.
- `.ts` and not the newer `.m4s`, because FFmpeg can encrypt `.ts` segments for Module 5.

### D3. A new folder for every attempt
`videos/{id}/hls/{quality}/{claim id}/seg_00000.ts`

- **Problem:** we want browsers and CDNs to keep segments for a year. If a retried job overwrote `seg_00003.ts`, some viewers would get the old one and some the new one.
- **What:** every attempt writes to its own folder, and `renditions.output_id` says which one counts. A file at a given address never changes.
- **Also solves the zombie:** it can only write into its own, unused folder.
- **Clean-up:** after a job, Postgres is *asked* which folder counts, and the others of that quality are deleted. Asking matters: if the connection drops during "save", the worker can't know whether it was saved.

### D4. The API builds the master playlist for every request
- **Why not a file?** It changes when 1080p arrives later, and several workers would have to rewrite it at the same moment.
- **Cost:** one small query per opened video. `max-age=5` lets a CDN answer a rush of viewers.

| File | Can it change? | Kept for |
|---|---|---|
| Segments, quality playlists | Never (D3) | 1 year, `immutable` |
| Master playlist | When another quality is ready | 5 seconds |

### D5. Two tables for watching
| | `watch_progress` | `playback_events` |
|---|---|---|
| Question | Where is this viewer now? | What happened? |
| Shape | One row per viewer and video, overwritten | One row per event, never changed |
| Key | `(viewer_id, video_id)` | `(session_id, seq, occurred_at)` |

### D6. Too many writes: write less often, and together
- **Problem:** 1,000 viewers saving every second are 1,000 writes per second.
- **A read replica doesn't help.** It helps with reads. Every write still goes to the main database, and then to the replica too.
- **What:** every 10 seconds, plus at once on pause, jump, end, and when the page is hidden or closed. 1,000 viewers become about 100 requests per second, and each carries the position and all events together.
- **Closing the tab:** a normal request is cancelled when the page goes away. `fetch` with `keepalive` may finish (like `sendBeacon`, but it can carry our viewer header).
- **Worst case** (browser crash): the viewer sees 10 seconds again.

### D7. Sending twice must not count twice
If the answer gets lost, the player sends the same events again. Every event has a number within its session, so the primary key recognises it and `ON CONFLICT DO NOTHING` skips it. The same idea as idempotent uploads and jobs.

### D8. Events are split by month (partitioning)
- **What:** `playback_events` is one name with one real table per month behind it.
- **Why:** deleting a month from a normal table means deleting millions of rows one by one. Here it's `DROP TABLE`: instant. And a question about this week doesn't open the other months.
- **The price:** an insert fails if its month has no table. So every migration and every worker (hourly) creates the tables for the next 3 months, and drops those older than 12.
- **The viewer's clock is not trusted.** A laptop set to 1970 would need a table that doesn't exist, so times more than a day off are replaced with ours.

### D9. Percentiles, not averages
Startup time is shown as p50 (half of the views were faster) and p95 (95% were faster). One viewer with a terrible connection ruins an average, and an average hides that 5% of viewers wait far too long.

### D10. Tuning the player: found by testing
With its default settings the player *did* switch, but after a slow moment it stayed on 240p for at least 55 seconds although the connection was fast again. Two causes:

1. **It buffers by size.** 240p is tiny, so it collected almost a minute in advance, all of which must be watched first. Now: at most 30 seconds.
2. **It remembers speed per second of downloading.** A 240p segment takes 0.3 seconds, so fast segments hardly counted against the slow one before. Now its memory is 3 times shorter.

With both, it asks for 720p again after 4 segments. The price: it reacts more to short dips. The 30-second buffer absorbs those.

## Known limits
- ⚠️ **Anyone with a segment's address can open it.** The bucket allows reading below `videos/*/hls/`; originals and file lists stay private. Module 5 closes this. Until then: not on the internet.
- **A viewer is a random id in the browser.** Nobody is logged in, so numbers can be faked, and another browser means another viewer. Module 5 replaces it.
- **A quality that becomes ready while you watch** appears when you open the video again.
- **Statistics read the raw events.** Fine for thousands of views. For millions we'd add a small table with totals per day.
- **No CDN yet.** The cache headers are ready for one; Module 7 measures the hit rate.

## ✏️ Self-check
1. Why can segments be cached for a year, but the master playlist only for seconds?
2. A colleague suggests a read replica because saving positions is too slow. What do you answer?
3. Why does a retried job write to a new folder instead of replacing the files?
4. What happens on the 1st of a month if nobody created a table for it? Who prevents that?
5. The player sends 20 events, the server saves them, and the answer gets lost. What happens next?
