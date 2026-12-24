# ─────────────────────────────────────────────────────────────────────────────
# StreamVault proxy image: nginx plus the built web page. Build context is the REPO ROOT:
#   docker build -f infra/nginx/Dockerfile .
#
# Stage 1 builds the React page; stage 2 is plain nginx with that page and our config.
# The same image runs on a laptop and on the server; environment variables decide the
# rest (see the ENV list below and docs/operations/proxy.md).
# ─────────────────────────────────────────────────────────────────────────────

FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=@streamvault/web
COPY tsconfig.base.json ./
COPY apps/web apps/web
RUN npm run build --workspace=@streamvault/web

# The official image fills in templates/ from environment variables when it starts.
FROM nginx:1.29-alpine

# Templates are filled in from environment variables when the container starts. They go
# to their own folder, so nothing is included by accident (see nginx.conf).
ENV NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx/generated \
    # Where the two sites listen. Locally: two ports. On the server: 443 with host names.
    APP_LISTEN=8080 \
    APP_HOST=_ \
    STORAGE_LISTEN=8081 \
    STORAGE_HOST=_ \
    S3_BUCKET=streamvault \
    # Fixed addresses from docker-compose.yml (why: ADR 0007)
    API_A_ADDRESS=172.30.0.11:3000 \
    API_B_ADDRESS=172.30.0.12:3000 \
    STORAGE_ADDRESS=172.30.0.10:9000 \
    # The storage address browsers use; the page's CSP must allow it
    STORAGE_PUBLIC_ORIGIN=http://localhost:8081 \
    CSP_EXTRA_CONNECT= \
    # Empty locally (no HTTPS); "max-age=31536000" once HTTPS works
    HSTS= \
    # API
    API_RATE_PER_SECOND=20 \
    API_BURST=60 \
    API_CONNECT_TIMEOUT=1s \
    API_READ_TIMEOUT=60s \
    API_MAX_FAILS=1 \
    API_FAIL_TIMEOUT=10s \
    # Uploads: one part per request (UPLOAD_PART_BYTES is 10 MiB) plus room
    UPLOAD_BODY_MAX=12m \
    # Segment cache. max_size is a target the cache manager trims toward, not a hard limit.
    SEGMENT_CACHE_MAX_SIZE=15g \
    SEGMENT_CACHE_KEYS=50m \
    SEGMENT_CACHE_INACTIVE=7d \
    SEGMENT_CACHE_VALID=30d \
    SEGMENT_CACHE_LOCK_TIMEOUT=10s

COPY infra/nginx/nginx.conf /etc/nginx/nginx.conf
COPY infra/nginx/templates /etc/nginx/templates
COPY --from=web /app/apps/web/dist /usr/share/nginx/html
RUN mkdir -p /etc/nginx/generated /var/cache/nginx/segments

EXPOSE 8080 8081
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8090/ >/dev/null || exit 1
