# ─────────────────────────────────────────────────────────────────────────────
# StreamVault worker image. Build context is the REPO ROOT, like the API image.
# Same two stages as apps/api/Dockerfile; the extra ingredient is FFmpeg.
# ─────────────────────────────────────────────────────────────────────────────
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/worker/package.json apps/worker/
RUN npm ci --workspace=@streamvault/worker --workspace=@streamvault/shared
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
RUN npm run build --workspace=@streamvault/shared
COPY apps/worker apps/worker
RUN npm run build --workspace=@streamvault/worker

FROM node:24-slim AS runtime
ENV NODE_ENV=production
# FFmpeg comes before our code: it rarely changes, so Docker keeps it cached.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/worker/package.json apps/worker/
RUN npm ci --workspace=@streamvault/worker --workspace=@streamvault/shared --omit=dev && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
# FFmpeg opens files from strangers, so not running as root matters most here.
USER node
WORKDIR /app/apps/worker
CMD ["node", "dist/worker.js"]
