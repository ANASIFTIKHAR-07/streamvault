# ADR 0002: Resumable Uploads

- **Status:** Accepted
- **Date:** 2026-12-18
- **Module:** 2 (Large uploads)
- **Builds on:** ADR 0001 D1 (bytes skip the API) and D2 (multipart)

## The flow

```
 Browser                        API                     Postgres            Storage
   │  POST /uploads              │                          │                  │
   │────────────────────────────►│ video + session (1 tx) ─►│                  │
   │◄──── videoId, part count ───│ start multipart ───────────────────────────►│
   │                             │                          │                  │
   │  POST .../part-urls [1,2,3] │                          │                  │
   │────────────────────────────►│ push expiry forward ────►│                  │
   │◄──── signed URLs ───────────│ (signing needs no network call)             │
   │                             │                          │                  │
   │  PUT part 1, 2, 3 ═══════════ file bytes, never via the API ═════════════►│
   │                             │                          │                  │
   │  after a cut: GET /uploads/:id → which parts arrived? ───────────────────►│
   │                             │                          │                  │
   │  POST .../complete          │ check real sizes, join ────────────────────►│
   │────────────────────────────►│ uploading → uploaded ───►│                  │
```

## The problem behind every decision here

**Postgres and storage can't share one transaction.** A crash can always land between them, leaving one updated and the other not. So: make each step safe to repeat, and check what storage really has before deciding.

## Decisions

### D1. Never trust the declared size: check it three times
| When | Check | Stops |
|---|---|---|
| Start | Declared size over the limit (10 GB, configurable) → `413` | Honest users with huge files |
| Signing | Only the parts this size needs, each URL locked to its exact byte count | Declaring 10 MB and sending 5 GB |
| Complete | Add up what really arrived; a wrong size → delete everything, `422` | Anything the first two missed |

The lock works because `content-length` is part of the signature. **Tested against RustFS 1.0.7:** bigger and smaller bodies both get `403`. Re-test when changing storage provider.

### D2. Storage is the truth for which parts arrived
- **What:** We don't keep a table of uploaded parts. Progress asks storage (`ListParts`).
- **Why:** The API never sees the bytes, so our table could only repeat what the browser *claims*.

### D3. Write to Postgres first, then storage
- **What:** The video and session rows are saved before the multipart upload starts.
- **Why:** If we crash in between, cleanup finds the row. The other way round, storage would hold (paid) parts nobody knows about.

### D4. Abandoned uploads expire 24 hours after the last activity
- **What:** Every signing or complete request pushes `expires_at` forward, so a slow but active upload never expires. A job then: (1) marks the upload aborted and the video `expired` in one transaction, (2) deletes the parts, (3) sets `purged_at`. If step 2 fails, `purged_at` stays empty and the next run retries.
- **Why this order:** decide in Postgres first, delete second. Deleting first could destroy an upload that is being completed at that moment.
- **Why parts need deleting:** they don't show up as files, but they take paid space.

### D5. `complete` is idempotent, and the video id is the key
- **What:** Repeating it returns the same success. If the parts are gone but the finished file exists at the right size, the earlier call crashed halfway: update Postgres and return success.
- **If nobody retries:** the cleanup job does the same check and *finishes* the upload instead of deleting a good file.

### D6. `expired` is its own status
- **What:** `uploading → expired` (terminal) replaces `uploading → failed` from ADR 0001 D6.
- **Why:** `failed → uploaded` is the retry path, but an abandoned upload has no file to retry. Now `failed` always means "processing failed, the original is safe".

### D7. Two storage addresses
- **What:** `S3_ENDPOINT` is for the API; `S3_PUBLIC_ENDPOINT` is for signed URLs.
- **Why:** Inside Docker, storage is `http://storage:9000`, which a browser can't reach. The host is part of the signature, so it can't be swapped afterwards.

### D8. Cleanup runs inside the API
- **What:** Every 10 minutes and at startup. Several API copies may run it at once, because each session is claimed with a conditional update (ADR 0001 D7). Module 3 kept it here (see ADR 0003).

### D9. The browser asks, it never remembers
- **What:** Whether after a pause, a refresh or a crash, the page asks the server which parts arrived and sends the rest. Only the video id and the file's name, size and date are saved in the browser.
- **Why:** Three situations, one code path. And a browser's own list of "parts I sent" can be wrong: the answer to the last one may have been lost.
- **Limit:** A web page may not reopen a file by itself, so after a refresh the user picks the same file again.

### D10. Retry temporary failures forever, stop on permanent ones
- **Temporary** (no connection, server restarting): retry with growing, slightly random waits (1s, 2s, 4s ... at most 30s). Random, so thousands of clients don't all return in the same second.
- **Permanent** (file too large, upload expired, file changed): stop and explain.
- **Silence counts as failure:** a pulled cable often gives no error, so a part with no progress for 30 seconds is sent again.

### D11. Two different CORS answers
- **API:** no CORS needed. The page calls `/api`, and the dev server forwards it, so the browser sees one address.
- **Storage:** CORS allows `PUT` from `WEB_ORIGIN` only, because parts go straight from the page to another address.
- CORS doesn't protect the bucket (only browsers obey it). The signed URLs do.

## Known limits
- **No login until Module 5.** Anyone who can reach the API can start uploads. Local use only.
- **Retried `POST /uploads`** creates a second, empty upload. It costs almost nothing and expires after 24 hours.
- **One connection reset** by storage showed up in Docker testing and did not recur; cause not found. The page retries such failures.

## ✏️ Self-check
1. Why can't the API just count the bytes as they arrive?
2. The server crashes right after storage joins the parts. Who fixes it, and how?
3. Why does cleanup update Postgres before deleting from storage?
4. Why is there no `upload_parts` table?
5. Why does the page wait longer after each failed try, and why is part of the wait random?
