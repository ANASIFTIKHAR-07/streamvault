# Benchmark 0003: AI Evaluation (20 questions)

- **Date:** 2026-12-23
- **Question:** Do answers point at the right moment, and does it say "not covered" instead of inventing?
- **Setup:** ADR 0006 as built: Deepgram Nova-3 (English), Gemini `gemini-embedding-2` and `gemini-3.5-flash-lite`, local Docker stack
- **Files:** [`eval/`](../../eval): lecture text, questions, runner, raw results (`results.json`)

## Result

| | Score |
|---|---|
| **All answers** | **20 / 20** |
| Answered at the right moment (within 30 s of the topic's start) | 15 / 15 |
| Said "not covered" for topics the video never mentions | 5 / 5 |
| Search: right moment as the **first** result | 13 / 15 |
| Answer time, median | 3.1 s (slowest 14.7 s, during a Gemini overload) |
| Chapters found | 8, each within 1 s of a true topic start (intro + closures merged into one) |

Rule for "correct", fixed before running: for a question the video answers, the first cited
moment is within ±30 s of the start of the topic that answers it. For one it doesn't, the
answer must be "not covered". A wrong time counts as wrong even if the text is right.

## How it was measured
1. A 3 min 48 s lecture on 9 topics (closures, event loop, promises, useEffect, indexes,
   HTTP caching, rate limiting, passwords) was spoken by Windows' built-in voice, **one
   paragraph per file**, so the true start of every topic is known to the millisecond
   (`timeline.json`), not guessed from the transcript.
2. Uploaded through the real upload API as English speech; the real worker transcribed it.
3. `eval/run-eval.mjs` asked the 20 questions through the real `/ask` and `/search` routes,
   as a signed-in viewer, and compared the times with the timeline.
4. One question was asked in Urdu about the English video, to test meaning across languages.

## What it tells us
- **Grounding works:** every cited moment was checked by our code (the quote is really in
  that piece) and none was invented. The 5 off-topic questions (Rust, Kubernetes, CSS grid,
  Python GIL, GraphQL) all came back "not covered".
- **Citations land 7–21 s after a topic starts**, on the sentence that answers, not on the
  topic's first word. That's the behaviour we want for "jump to the moment".
- **Across languages works:** the Urdu question about passwords found the English part.
- **Search's 2 misses went to the introduction**, which names every topic once, so it
  matches many questions a little. A real lecture's intro does the same. Hybrid ranking
  can't tell "mentions" from "explains"; the Q&A step can, which is why answers scored
  15/15 while search's first result scored 13/15.
- **Meaning search always returns its nearest pieces** above the 0.55 similarity floor,
  so a search for an off-topic phrase still lists something. Fine for search (the viewer
  sees the text), wrong for answers, which is why answers need a checked quote.
- **Gemini overloads happen:** one 503 "high demand" stopped the first run. Since then
  overloads are asked again twice (1 s, 2.5 s) before the viewer sees "busy".

## What it doesn't tell us ⚠️
- **The speech was synthetic and clean.** Real recordings have noise, accents, and people
  talking over each other. Deepgram's accuracy on real Urdu-English speech was tested
  separately (ADR 0006 D3) on one 76 s voice note, not on a lecture.
- **The questions were written by the person who wrote the lecture,** so they use its
  words more often than a real student would.
- 20 questions and one video: a smoke test of the pipeline, not a statistical result.
- A larger set (real lectures, questions from real viewers, Urdu lectures) should re-tune
  the 0.55 similarity floor and the 45 s chunk size. The runner is ready for it.

## Cost of this run
Deepgram ~3.8 min of audio ≈ $0.02. Gemini: free tier.
