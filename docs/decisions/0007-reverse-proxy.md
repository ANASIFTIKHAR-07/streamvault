# ADR 0007: nginx in Front of Everything

- **Status:** Accepted
- **Date:** 2026-12-24
- **Module:** 7 (Production), before the first deploy
- **Builds on:** ADR 0002 (signed uploads), ADR 0004 (streaming), ADR 0005 (security)
- **How to run and test it:** [docs/operations/proxy.md](../operations/proxy.md)

## The problem

Until now each part had its own door: the page on Vite, the API on port 3080, storage on 9000, and Postgres and Redis on their own ports. On a server that means five things to protect, no HTTPS in one place, and one API copy that, if it stops, takes the site with it.

## The decision

```
                    internet: ports 80 and 443 only (locally 8080 and 8081)
                                       │
                                     nginx
          ┌───────────────┬────────────┴───────────┬────────────────────────────┐
     /  the page       /api/ → api-a, api-b     s3.<host> → storage           (HTTPS at deploy)
     built files       two copies, balanced     segments: cached, public
     from disk         real visitor address     signed upload parts: passed on
                                                everything else: 403
                       Postgres, Redis, storage, API: no public ports
```

| Choice | Why |
|---|---|
| **nginx**, not Caddy | The industry standard, and what interviews ask about. Caddy's one advantage, automatic HTTPS, is a single certbot command for us |
| **One image** with the built page and the config, filled in from environment variables at start | The laptop and the server run the same thing; only settings differ |
| **Storage on its own address** (`s3.<host>`, locally `:8081`), passed on unchanged | Upload links are signed (Signature V4) and the host name is part of the signature. nginx passes the host, path and query on exactly as received |
| **A narrow door to storage**: read `seg_*.ts`, `PUT` a part that carries an upload id, a part number and a signature, its `OPTIONS` check. All else 403 | The browser does only those two things. Starting, listing, finishing and aborting uploads are done by the API, inside. Storage checks signatures itself; this keeps the rest of the S3 API off the internet |
| **Cache segments in nginx**, never keys, playlists or API answers | Segments are encrypted, the same for everyone, and never change: each processing run writes to a new `outputId` folder, so the address names exact bytes. The cache key is the path. Keys and playlists are per person (`private, no-store`) |
| **`proxy_cache_lock`** | 1,000 viewers asking for the same new segment become one request to storage; the others wait for that copy |
| **Serve the cached copy when storage fails** (`proxy_cache_use_stale`) | A segment can't go stale: it never changes |
| **Two API copies** | Proves the API keeps nothing in memory. One can stop (a deploy, a crash) and viewers don't notice |
| **Vite stays the front in development**, sending `/api` through nginx | nginx reaching Vite on Windows would mean Vite listening on the network (its dev server has had file-reading vulnerabilities) and a WSL address that changes. The API is behind nginx in every mode; only the page's source differs |

## What nginx does not have, and what we do instead

**Active health checks** (nginx pinging `/health`) are in NGINX Plus, the paid version. Free nginx has **passive** ones: a copy that fails is left alone for `fail_timeout`, and the request is tried on the other copy. nginx never repeats a `POST` or `PUT` by itself (it can't know whether the first one already happened), so a request that isn't safe to repeat is never sent twice.

Two things we found by stopping containers in `tests/proxy`:

1. **A stopped container doesn't refuse connections, it just never answers**: its address leaves Docker's network. So the connect timeout decides how quickly nginx gives up on it: 1 second (a live copy on Docker's network accepts in about a millisecond). Every copy is tried before giving up.
2. **Docker gives a restarted container a new address.** With names looked up again (`resolve`), nginx kept trying the old, dead address for a while, and while one of the two names didn't resolve it made only one try: about 1 viewer request in 100 failed with 504 during a restart. **Fix: fixed addresses.** The compose file pins nginx (`.2`), storage (`.10`) and the API copies (`.11`, `.12`) on a fixed subnet, with Docker's automatic addresses kept to `.128` and up, and nginx points at the addresses, not names. A stopped copy is then simply an address that doesn't answer. It also means nginx starts even when a copy is down, which it can't when it has to look a name up, and the API can trust exactly one address, nginx's, for `X-Forwarded-For`.

## Limits we accept

- **The cache adds no bandwidth.** nginx and storage share one server's disk and network. The cache saves storage work and merges duplicate requests; outgoing bandwidth is still the ceiling. A CDN (`MEDIA_BASE_URL`) fixes that, later.
- **`max_size` is a target, not a quota.** The cache manager trims toward it in the background, so the cache can briefly go over. It has its own volume; on the server, its own disk partition makes it a hard limit. Watch it: [operations](../operations/proxy.md#watching-the-cache).
- **Segments are public.** Anyone with the address can download them. They're encrypted; without a key from the API they're noise (threat model).
- **One nginx is one point of failure.** Two would need a floating address or a load balancer in front. For one server, not worth it.

## Alternatives

| Option | Why not |
|---|---|
| Caddy | Fine, and HTTPS is automatic. nginx is more widely used and teaches the same concepts |
| Storage behind a path (`/media/…`) instead of its own address | The signature covers the path; rewriting it breaks every upload link |
| Let the API stream segments | Every segment through Node: CPU and memory for bytes the API doesn't need to see |
| `deploy.replicas: 2` for the API | One service name for both; nginx would see one address. Two named services make the test "stop one" possible and the logs clear |
| Names with `resolve` instead of fixed addresses | Tried first. Restarts change addresses, and we measured failed requests during them (above) |
