# The Mates web app, and the setup step that prepares the Convex backend.
# One image does both, so the functions that are deployed always match the
# pages that call them.
#
# NEXT_PUBLIC_ values are written into the browser's code when the app is
# built, so they are build arguments: change one, then build again. No secret
# is a build argument.

# Convex's own image, only for the small program that makes an admin key.
ARG CONVEX_BACKEND_IMAGE=ghcr.io/convex/convex-backend@sha256:3556a7d15dfd037b0c82c2dba3f4d7103eb800a1d11de4112a5460f336f8a06b
FROM ${CONVEX_BACKEND_IMAGE} AS convex

FROM oven/bun:1.3@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4 AS bun

FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
# patches/ is read by bun install.
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile
COPY . .
ARG NEXT_PUBLIC_CONVEX_URL
ARG NEXT_PUBLIC_BASE_APP_URL
ARG NEXT_PUBLIC_SUPPORT_EMAIL
ARG NEXT_PUBLIC_PRIVACY_URL
ENV NEXT_PUBLIC_CONVEX_URL=$NEXT_PUBLIC_CONVEX_URL \
    NEXT_PUBLIC_BASE_APP_URL=$NEXT_PUBLIC_BASE_APP_URL \
    NEXT_PUBLIC_SUPPORT_EMAIL=$NEXT_PUBLIC_SUPPORT_EMAIL \
    NEXT_PUBLIC_PRIVACY_URL=$NEXT_PUBLIC_PRIVACY_URL \
    NEXT_TELEMETRY_DISABLED=1
# The build needs about 6 GB of memory.
RUN test -n "$NEXT_PUBLIC_CONVEX_URL" \
  && NODE_OPTIONS=--max-old-space-size=6144 bun run build

FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# The whole folder, development packages included: the setup step type-checks
# and deploys the functions from here.
COPY --from=build --chown=node:node /app ./
RUN chown node:node /app
# Only its owner may run it. Not --chmod: that needs BuildKit, which Docker from Homebrew comes without.
COPY --from=convex --chown=node:node /convex/generate_key /usr/local/bin/generate_key
USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "exec node node_modules/next/dist/bin/next start -H 0.0.0.0 -p ${PORT:-3000}"]
