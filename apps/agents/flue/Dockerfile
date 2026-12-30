# Flue node target: `vite build` emits dist/server.mjs and externalizes our
# dependencies, so node_modules must be present at runtime.
# Bun is the package manager (this folder's bun.lock), so the dependency
# stages use bun; the runtime is node, which is what Flue targets. Built from
# this folder: `docker build apps/agents/flue`.

# Production dependencies only — no vite/@flue/vite in the shipped image.
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Full dependencies, for the build itself.
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bunx vite build

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# tini as PID 1: node was not designed for it, and Flue needs a clean SIGTERM
# to settle in-flight submissions before the process goes away. git: the
# public-app check reads an app's code out of its repository bundle
# (src/sandboxes/app-launch-check.ts).
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
# Run on its own before Flue starts (docker-compose.yml, railway-template.md).
COPY --from=build /app/scripts/ensure-database.mjs ./scripts/ensure-database.mjs
# The app starter, which the app builder uploads into each new app's sandbox.
COPY --from=build /app/template-app ./template-app
# What the app builder reads before it designs (design-references/README.md).
COPY --from=build /app/design-references ./design-references
USER node
# The host supplies PORT; Flue's server honors it.
EXPOSE 8787
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/server.mjs"]
