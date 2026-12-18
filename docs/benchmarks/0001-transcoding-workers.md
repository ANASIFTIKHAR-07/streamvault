# Benchmark 1: transcoding with 1, 2 and 4 workers

**Date:** 2026-12-19 · **Question:** does the work finish sooner when we add workers?

## Setup
- **Work:** 4 videos, 20 seconds each, 1080p at 30 fps, 4 qualities = **16 jobs** (80 seconds of video)
- **Machine:** laptop, Intel i3-1115G4. Docker (WSL) gets 2 of its 4 threads, which Linux reports as **2 threads of 1 physical core**, and 3 GB of memory. Postgres, Redis and storage run on the same core.
- **Encoder:** x264 `veryfast`, crf 23
- **Method:** each setup ran once. Time is from the first job's start to the last job's end, read from `renditions`.

## Results

| Workers | Threads per FFmpeg | Total time | Speed-up | Time per job |
|---|---|---|---|---|
| 1 | 1 | 251.8 s | 1.00× | 15.7 s |
| 2 | 1 | 180.5 s | **1.39×** | 21.1 s |
| 4 | 1 | 183.3 s | 1.37× | 41.3 s |
| 1 | automatic | 188.6 s | 1.34× | 11.8 s |

No job failed or was done twice in any run.

## What it means
1. **Adding workers helps until the CPU is full, and then not at all.** Workers 3 and 4 only shared the same core: each job took twice as long, so the total stayed equal.
2. **2 workers gave 1.39×, not 2×,** because two threads of one core share its calculating units.
3. **Our own coordination costs almost nothing.** With one worker, 251.4 of 251.8 seconds were spent on jobs. Queue, outbox and claims took the remaining 0.4 s for 16 jobs.
4. **On one machine, let FFmpeg use all threads and run one worker.** It's about as fast, and the first video is ready sooner. More workers make sense on more *machines*.

## What we have NOT shown
That 4 workers on 4 machines are 4× faster. The design allows it, because workers share nothing but Postgres, Redis and storage, but this laptop can't measure it. To be measured in Module 7 on real servers.
