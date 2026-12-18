# ─────────────────────────────────────────────────────────────────────────────
# StreamVault API image. Build context is the REPO ROOT (npm workspaces):
#   docker build -f apps/api/Dockerfile .
#
# MULTI-STAGE BUILD: stage 1 has TypeScript and all dev tools to compile;
# the final stage has only compiled JavaScript + production dependencies.
# Smaller image, faster deploys, fewer things an attacker could use.
# ─────────────────────────────────────────────────────────────────────────────

# ── Stage 1: install everything and compile TypeScript → JavaScript ──
FROM node:24-slim AS build
WORKDIR /app

# Copy ONLY the dependency manifests first. Docker caches each step: as long as
# these files don't change, `npm ci` is skipped on rebuilds, even if code changed.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace=@streamvault/api --workspace=@streamvault/shared

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
RUN npm run build --workspace=@streamvault/shared
COPY apps/api apps/api
RUN npm run build --workspace=@streamvault/api

# ── Stage 2: the image that actually runs ──
FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace=@streamvault/api --workspace=@streamvault/shared --omit=dev && npm cache clean --force

COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY packages/shared/drizzle packages/shared/drizzle

# Don't run as root: if the app were compromised, the attacker gets a limited user.
USER node
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["node", "dist/server.js"]
