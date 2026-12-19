# Benchmark 0002: Startup Time (local baseline)

- **Date:** 2026-12-19
- **Question:** How long from opening the player until the first frame can be shown?
- **Purpose:** a baseline. Module 7 repeats it with a CDN and real distances.

| Connection | Player p50 | Player p95 | Whole page p50 | Whole page p95 | Runs |
|---|---|---|---|---|---|
| Local, no limit | **134 ms** | **167 ms** | 578 ms | 661 ms | 20 |
| 20 Mbit/s | 428 ms | 472 ms | 879 ms | 971 ms | 20 |
| 5 Mbit/s | 1,268 ms | 1,315 ms | 1,705 ms | 1,826 ms | 12 |

- **Player:** from the moment the player exists until the first frame is loaded. It includes our API (saved position, master playlist), the quality playlist and the first segment. This is also what the "Startup" statistic under the player shows.
- **Whole page:** from opening the address, with the development server (the built version loads fewer files).

## How it was measured
The 60-second 1080p test video, opened again and again in the built-in browser. Segments came through a small proxy that limits the speed and forbids caching, so every run is a cold start. One warm-up run per speed was thrown away.

## What it tells us
- **On a normal connection, the first segment is nearly all of it.** It's about 750 KB in 480p: 0.3s at 20 Mbit/s, 1.2s at 5 Mbit/s. Our own API and database take around 0.1s.
- **So the levers are** a smaller first segment (start in 240p, or shorter segments) and a CDN close to the viewer, not a faster database.

## What it doesn't tell us
- There's no distance here. Every request to a server far away adds its travel time, and we make four in a row.
- One viewer at a time. Many at once are Module 7.
