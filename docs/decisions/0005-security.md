# ADR 0005: Accounts and Secure Playback

- **Status:** Accepted
- **Date:** 2026-12-19
- **Module:** 5 (Security)
- **Builds on:** ADR 0004 (streaming)
- **Read with:** [threat model](../architecture/threat-model.md)

## The flow

```
 Player                               API                          Postgres        Storage / CDN
  │ POST /play  (login cookie) ──────►│ may Sara watch this? ─────►│ video_access     │
  │                                   │ is this her device? ──────►│ active_devices   │
  │◄── ticket cookie, 5 minutes ──────│                            │                  │
  │ GET master + quality playlist ───►│ ticket ok?                 │                  │
  │ GET seg_00000.ts ────────────────────────────────────────────────────────────────►│
  │◄──────────────────────────────── scrambled video ─────────────────────────────────│
  │ GET keys/0  ─────────────────────►│ ticket ok? access? device? │ video_keys       │
  │◄── 16 bytes ──────────────────────│                            │                  │
  │ every 10s: report ───────────────►│ the same checks, new ticket│                  │
  │ after 1 minute: GET keys/1 ──────►│ the same checks again      │                  │
```

**The idea:** megabytes of scrambled video may lie in public, on any CDN. We only guard 16 bytes per minute. So security doesn't cost us scalability.

## Decisions

### D1. Login in a cookie, session in Postgres
- **Cookie, not `localStorage`:** a script can read everything in `localStorage`. It can't read an `HttpOnly` cookie. The browser sends it by itself, so our own code never touches it either.
- **The price of cookies** is CSRF: another website can make your browser send a request *with* your cookie. Two answers: `SameSite=Lax`, and we refuse requests whose `Origin` isn't our page.
- **Session row, not JWT:** a JWT is valid until it expires, whatever happens. Ours ends when we delete the row.
- The database stores only the **hash** of the token.

### D2. Authorization in one place
`access.getVideoFor(user, video)` returns the video and the role, or nothing. Every route uses it. "Not yours" and "doesn't exist" give the same 404, so nobody can find out which videos exist.

### D3. Tickets: signed, short, personal
- **Content:** user, device, video, end time, plus an HMAC signature.
- **5 minutes**, because a stolen ticket works until it ends. A film takes longer, so every report (10 seconds) brings a new one.
- **Also a cookie**, so it's never in an address that could be shared, logged or bookmarked.
- **What it's for:** playlists are answered without asking the database about access. It also proves the caller went through the full check a short time ago.

### D4. A new key for every minute of video
- **Problem:** what you've handed out, you can't take back. With one key per video, someone who lost access could still open everything.
- **What:** 10 segments of 6 seconds share a key. Each key request checks access and device in the database.
- **Result:** our own player stops at its next report, within 10 seconds. A hacked player can use the keys it already has: about 1 to 2 minutes.
- **All qualities share the keys**, so switching quality doesn't need a new one. Every segment has its own random IV, because the same key with the same IV would show which segments begin alike.
- **The worker encrypts**, not FFmpeg: we need the key change at exactly the same segment in every quality.

### D5. Keys are locked with a master key (envelope encryption)
`video_keys` holds keys encrypted with `KEY_ENCRYPTION_KEY` from the environment. The database alone is useless, and so is the master key alone. Each locked key is tied to its row, so it can't be copied to another video.

**If the master key is lost**, the videos must be processed again from their originals. So back it up, but not next to the database.

### D6. One active device: ask before taking over
- **The table enforces it:** `user_id` is the primary key, so a second row is impossible.
- **The newest device wins, if the viewer wants it.** Opening a page on the phone doesn't stop the laptop. The phone shows "Watch here", and pressing it does.
- **An empty battery blocks nobody:** a device that was silent for 30 seconds is ignored.
- **A device is a signed-in browser.** Two tabs in the same browser count as one.
- The check and the change are one statement, so two devices pressing at the same moment can't both win.

### D7. Watermark drawn by the browser
Email and id, half transparent, in a new place every 12 seconds. The full-screen button covers the picture *and* the watermark; the browser's own button would leave it behind. It stops ordinary people, not experts (threat model, section 4).

### D8. Rate limits in Redis, and open when Redis is down
The counters are shared by all API copies. If Redis fails, we let people through: for a video service, "nobody can watch" is worse than "a limit is missing for a minute". A bank would decide the opposite.

### D9. A "no" is not a lost connection
Found by testing: with an expired ticket, hls.js asked for the same key 8 times over all qualities, waited, and used up the viewer's own rate limit. Playback came back after 9 seconds. Now the player reacts to the first refusal: stop, ask for a new ticket, continue (1.3 seconds). The answer to that question also tells it whether it must stop for good.

## Changes to earlier decisions
- **ADR 0004 D4:** the playlists now go through the API and need a ticket, so a CDN no longer caches them. Only segments are cached, and they're 99.9% of the traffic.
- **ADR 0004 known limits:** segments are still public, but encrypted. The random viewer id is gone.
- **Data model:** `video_keys` is 1 : N, not 1 : 1. There's no `role` on `users`: whoever uploads a video is its owner, and the same person can be a viewer of another.

## Known limits
See the threat model, sections 4 and 5. The most important: emails aren't verified, there's no password reset, and everyone can sign up.

## ✏️ Self-check
1. Sara's access is removed while she watches. What happens after 10 seconds? And with a hacked player?
2. Why does the ticket have a signature, but isn't encrypted?
3. Why do we use a slow hash for passwords, but a fast one for the login token?
4. Redis is down. Can people still watch? Can someone now try many passwords?
5. Why is the user the primary key of `active_devices`?
