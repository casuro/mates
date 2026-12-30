# The phone agent (src/agent.ts), a LiveKit worker that runs apart from the
# Flue server so audio never waits on a mate's turn. Build it with
# this folder as the context.

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# ca-certificates: LiveKit's native client (rtc-node) checks TLS against
# the system's root store, which the slim image does not have; without it
# every call fails to join its room ("no native root CA certificates").
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist/agent.mjs ./dist/agent.mjs
COPY --from=build /app/package.json ./package.json
# Turn-detection and VAD model files, fetched once at build time.
RUN node dist/agent.mjs download-files
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/agent.mjs", "start"]
