# Operating nginx

Why it's built this way: [ADR 0007](../decisions/0007-reverse-proxy.md). Config: `infra/nginx/`.

## Addresses

| | Laptop | Server |
|---|---|---|
| The page and `/api` | `http://localhost:8080` | `https://<host>` |
| Storage, for browsers | `http://localhost:8081` | `https://s3.<host>` |
| Page with live reload (development) | `http://localhost:5173` (Vite, `/api` goes through nginx) | not used |

Locally storage gets a port instead of a subdomain: Node on Windows can't resolve `s3.localhost`, which the proxy tests need.

## Start, rebuild, look

```powershell
wsl docker compose up -d --build            # everything; nginx after both API copies are healthy
```
```powershell
wsl docker compose up -d --build proxy      # after changing infra/nginx or the web page
```
```powershell
wsl docker compose logs -f proxy            # one JSON line per request
```
```powershell
wsl docker exec svi-proxy nginx -T          # the config as nginx sees it, variables filled in
```

The log has `request_id` (the API logs the same id as `reqId`), the address, `upstream` (which copy answered, and every copy tried, comma-separated) and `cache` (HIT, MISS, STALE). It logs paths without their query, because queries hold upload signatures and playback tickets.

## Settings

In `.env` (the compose file passes them on). Defaults are in `infra/nginx/Dockerfile`.

| Variable | Default | What it does |
|---|---|---|
| `PROXY_APP_PORT`, `PROXY_STORAGE_PORT` | 8080, 8081 | Ports on this computer |
| `S3_PUBLIC_ENDPOINT` | `http://localhost:8081` | The storage address in upload links and segment addresses; also allowed by the page's CSP |
| `WEB_ORIGIN` | `http://localhost:8080,http://localhost:5173` | Pages allowed to call the API and upload (comma-separated) |
| `TRUST_PROXY` | `172.30.0.2` | Who may tell the API the visitor's address: nginx's fixed address only |
| `SEGMENT_CACHE_MAX_SIZE` | `15g` | Cache size nginx trims toward |
| `PROXY_API_RATE_PER_SECOND`, `PROXY_API_BURST` | 20, 60 | Coarse per-address limit on `/api` (the exact limits are in the API) |

Fixed addresses (`docker-compose.yml`, subnet `172.30.0.0/24`): nginx `.2`, storage `.10`, API copies `.11` and `.12`; Docker's automatic ones are `.128` and up. Change them in the compose file and in `API_A_ADDRESS`, `API_B_ADDRESS`, `STORAGE_ADDRESS` together.

More, set in `infra/nginx/Dockerfile` or as `environment:` on the proxy service: `API_CONNECT_TIMEOUT` (1s), `API_READ_TIMEOUT` (60s), `API_MAX_FAILS` (1), `API_FAIL_TIMEOUT` (10s), `UPLOAD_BODY_MAX` (12m, must exceed `UPLOAD_PART_BYTES`), `SEGMENT_CACHE_KEYS` (50m, about 400,000 segments), `SEGMENT_CACHE_INACTIVE` (7d), `SEGMENT_CACHE_VALID` (30d), `SEGMENT_CACHE_LOCK_TIMEOUT` (10s), `HSTS` (empty until HTTPS works), `CSP_EXTRA_CONNECT` (a CDN address later), `APP_LISTEN`, `APP_HOST`, `STORAGE_LISTEN`, `STORAGE_HOST`.

## Testing

```powershell
npm run test:proxy
```

Runs against the running stack, through nginx. It creates a test account and two small uploads (no sound, so no speech credit) and waits for the worker. It checks:

- the page's security headers, the fallback for `/watch/<id>`, a year's cache on built files, `no-store` on API answers
- that a faked `X-Forwarded-For` doesn't escape the per-address limits
- that storage refuses listing, reading originals and playlists, deleting, and starting, finishing or aborting uploads
- Signature V4 through nginx: the CORS check, a forged signature and a changed host name refused, every part uploaded, the API joining them, and a part refused after an abort
- the cache: MISS then HIT, **40 requests at once for a new segment reach storage once**, separate entries per output version, byte ranges from the cache, and keys and playlists never cached

```powershell
$env:PROXY_DOCKER_TESTS = "1"; npm run test:proxy; Remove-Item Env:PROXY_DOCKER_TESTS
```

This also **stops containers on purpose**: one API copy during playback (no request may fail), then storage (cached segments must still play, uncached ones fail in about 2 seconds).

Against the server, after deploy:

```powershell
$env:PROXY_APP_URL = "https://<host>"; $env:PROXY_STORAGE_URL = "https://s3.<host>"; npm run test:proxy
```

### A Windows quirk

When storage refuses an upload part before reading it (wrong signature, upload aborted), nginx answers at once. But Windows' WSL port forwarding holds that answer until the browser has sent the whole 10 MB part. So on the laptop a refused part takes as long as an accepted one. From inside WSL, or on a real server, the answer is immediate. The tests send small bodies for refusals.

## Watching the cache

`max_size` is a target the cache manager trims toward in the background, not a hard limit, so check the real size:

```powershell
wsl docker exec svi-proxy du -sh /var/cache/nginx/segments
```
```powershell
wsl docker system df -v | Select-String proxycache
```

Hit ratio from the log (last 10,000 segment requests):

```powershell
wsl docker logs --tail 10000 svi-proxy | Select-String -Pattern '"cache":"([A-Z]+)"' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Group-Object | Select-Object Name, Count
```

Empty it (for a cold-cache benchmark):

```powershell
wsl docker compose rm -sf proxy; wsl docker volume rm secure-video-infra_proxycache; wsl docker compose up -d proxy
```

On the server, put the cache on its own block volume or partition, so a full cache can't fill the disk Postgres writes to.

## Production (at deploy)

Planned for the deploy step of Module 7, not yet done:

- `docker-compose.prod.yml`: no `ports` on Postgres, Redis, storage or the API, and nginx on 80 and 443
- HTTPS with Let's Encrypt (certbot), `APP_LISTEN="443 ssl"`, `APP_HOST=<host>`, `STORAGE_HOST=s3.<host>`, `HSTS="max-age=31536000"`, and port 80 redirecting to HTTPS
- `S3_PUBLIC_ENDPOINT=https://s3.<host>`, `WEB_ORIGIN=https://<host>`, `NODE_ENV=production` (secure cookies)

## Benchmarks (on the server)

The laptop runs the load, nginx, storage and the API on the same 2 CPUs, so latency, CPU and bandwidth measured there mostly measure the laptop. The functional numbers above (requests reaching storage, hit or miss) are reliable anywhere. The comparison is done on the server with k6, from outside:

| Run | Setup |
|---|---|
| Direct storage | Temporarily publish storage on a separate port, for this run only |
| Cold nginx cache | Cache volume emptied (above) |
| Warm nginx cache | Same run again |
| Mixed | Viewers on different videos and qualities, joining at different times |

Measured: requests reaching storage, cache hit ratio, P95 and P99 time to first byte and to whole segment, CPU (nginx, storage, API), disk I/O, and outgoing bandwidth. Results go in `docs/benchmarks/0004-…`.
