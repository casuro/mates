# The release image: Next.js standalone output on Node 26, as a non-root user.
# Built by Mates' release job from a tagged commit; no secrets are baked in,
# the platform sets them on the machine. The job builds every app with the
# starter's current copy of this file, so an app's own copy is not read.

# Bun installs the packages and runs the scripts; Node runs the app.
FROM node:26-slim AS base
WORKDIR /app
COPY --from=oven/bun:1.5.0-slim /usr/local/bin/bun /usr/local/bin/bun

FROM base AS deps
# package-lock.json: an app from before the starter used Bun, whose versions
# Bun reads from it. With no lockfile at all --frozen-lockfile would install
# whatever is newest, so that is refused here.
COPY package.json bun.lock* package-lock.json* ./
RUN test -f bun.lock || test -f package-lock.json || { echo "No bun.lock: run bun install and save it with the app"; exit 1; }
RUN bun install --frozen-lockfile

FROM base AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The release job checks the types itself, beside this build (next.config.ts).
RUN CASURO_TYPES_CHECKED=1 bun run build

FROM node:26-slim AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Migrations ship with the image so they can be applied from it
# (node scripts/migrate.mjs); the standalone output already holds `postgres`.
COPY --from=build --chown=node:node /app/drizzle ./drizzle
COPY --from=build --chown=node:node /app/scripts ./scripts
USER node
EXPOSE 3000
CMD ["node", "server.js"]
