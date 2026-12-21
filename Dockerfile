# syntax=docker/dockerfile:1
# Pokescout, built and run as one container on this computer only (docker-compose.yml).
# Secrets never enter the image: .dockerignore keeps .env out, and compose passes it at run time.
ARG BUILD_IMAGE=node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7
# Distroless: Node and its libraries only, with no shell, package manager or npm, running as an unprivileged user.
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe

# 1. Build the React client with every dependency.
FROM ${BUILD_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY client ./client
COPY shared ./shared
RUN npm run build

# 2. Production dependencies only, and the empty data folder the app user owns.
FROM ${BUILD_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && mkdir /data && touch /app/.container

# 3. The runtime.
FROM ${RUNTIME_IMAGE}
# The commit this image was built from, shown by /healthz so a deploy can tell its build is live.
ARG POKESCOUT_VERSION=dev
ENV POKESCOUT_VERSION=${POKESCOUT_VERSION} \
    UV_THREADPOOL_SIZE=16 \
    NODE_ENV=production \
    PORT=3019 \
    POKESCOUT_LISTEN_HOST=0.0.0.0 \
    POKEMON_FLIPPER_STORAGE=file \
    POKESCOUT_DURABLE_BROWSE=1 \
    POKEMON_FLIPPER_DATA_DIR=/data
WORKDIR /app
# The code belongs to root and is read-only to the app; only /data is writable.
COPY package.json tsconfig.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /usr/bin/flock /usr/bin/flock
RUN ["/usr/bin/flock", "--version"]
COPY server ./server
COPY shared ./shared
COPY scripts/start.mjs ./scripts/start.mjs
COPY client/src/popular-cards.json ./client/src/popular-cards.json
COPY --from=build /app/client/dist ./client/dist
RUN ["/nodejs/bin/node", "--import", "tsx", "--input-type=module", "-e", "await import('./server/grading/saved-grades.ts')"]
# Marks a container for listenHost (the cloud has no /.dockerenv).
COPY --from=deps /app/.container ./.container
# Saved data (accounts, sessions, grader photos, caches, spend ledgers) lives on a volume.
COPY --from=deps --chown=65532:65532 /data /data
USER 65532:65532
VOLUME ["/data"]
EXPOSE 3019
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:3019/api/account',{headers:{'X-Pokemon-Flipper':'1'}}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The image's entrypoint is node itself.
CMD ["--import", "tsx", "scripts/start.mjs"]
