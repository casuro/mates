# Flue Agents

The server that hosts the agents of Mates. It is a Flue app (`@flue/runtime`,
Node, built with Vite) that runs mates (a person's assistants, each with its
own computer) and the app builder for Apps. Nobody opens it in a browser: the web app,
Convex, the phone worker, Telegram and Slack call it over HTTP.

## How it connects

What calls this server:

- **The web app**, only through its `/api/flue/*` proxy
  (`apps/web/src/lib/flue/proxy.ts`). The proxy checks who is signed in and a
  Convex access query, then forwards with a bearer token. Browsers never talk
  to this server directly.
- **Convex actions** in `apps/web/convex`: mate routines and channel wakes (`mates/routines.ts`, `mates/channelWake.ts`).
- **The phone worker** (`apps/agents/phone/src/mate-link.ts`), over Flue's
  HTTP conversation API at `/agents/mate/<mateId>`.
- **Telegram** at `/channels/telegram/webhook` and **Slack** at
  `/channels/slack/webhook`. Both sit outside the bearer token and are checked
  by their own secret or signature (`src/channels/telegram.ts`,
  `src/channels/slack.ts`).

What this server calls:

- **Convex** (the web app's backend): glue queries and mutations with
  `CONVEX_URL` and the shared secret (`src/glue.ts`), and each model turn's
  cost booked by `src/observer.ts`.
- **OpenRouter** for every model call (`src/providers.ts`, `src/models.ts`),
  its stated cost per call (`src/openrouter-cost.ts`).
- **Boat or E2B** machines, through one interface with a file per provider
  ([`src/sandboxes/providers/`](src/sandboxes/providers/README.md)): the app
  builder's project (`src/sandboxes/app-project.ts`) and a mate's desktop and
  browser (`src/sandboxes/desktop.ts`, `src/sandboxes/browser.ts`).
- **Postgres** for durable conversations (`src/db.ts`).
- **LiveKit** to dispatch a mate's outbound phone call to the phone worker
  (`src/channels/phone.ts`).
- **Telegram and Slack** APIs to reply (`src/channels/`).
- **TinyFish** for a mate's `web_search`, `web_fetch` and `web_task`
  (`src/tinyfish.ts`, `src/web-tools.ts`).
- **OpenRouter's Image API** for a mate's `generate_image`
  (`src/image-tools.ts`), on the same `OPENROUTER_API_KEY`.
- **Plugin MCP servers** a mate's owner has connected (`src/mate-tools.ts`).

## Run it locally

Prerequisites: bun, and Docker if you want conversations to survive a restart.

```bash
cd apps/agents/flue
bun install --frozen-lockfile
cp .env.example .env      # then fill in the values
bun dev                   # vite dev on http://127.0.0.1:8787
```

- `.env` is read with `dotenv` and is git-ignored. `.env.example` explains
  the variables.
- `CONVEX_URL` is the dev Convex deployment the web app uses, and
  `FLUE_AGENT_SECRET` must equal the value set on that Convex deployment.
- Without `DATABASE_URL` Flue uses a store it empties at every start;
  `FLUE_DEV_DB` names a file to keep conversations in. `.env.example` has the
  `docker run` command for a local Postgres on port 5433.
- A web app running in development reaches this server at
  `http://localhost:8787` when it has no Flue address configured
  (`flueUpstream` in the proxy file); `FLUE_BUILDER_URL` in the web app's env
  points the app builder and mates at it explicitly.
- `FLUE_ACCESS_TOKEN` is required here too: without it every route but
  `/health` and `/channels/*` answers 503. Pick any long random value
  (`openssl rand -hex 32`) and give the web app the same one, as
  `FLUE_BUILDER_TOKEN` when `FLUE_BUILDER_URL` points here, otherwise as
  `FLUE_EVAL_TOKEN`, in `apps/web/.env.local`; a local phone worker sends it
  as its own `FLUE_ACCESS_TOKEN`.
- `GET /health` answers with `ok` and the fallback models.

## Environment variables

Locally these live in `apps/agents/flue/.env`; in deployed environments they are
variables of the service you run it as.

| Name | What it is for |
|---|---|
| `OPENROUTER_API_KEY` | All model calls and the routing decision |
| `CONVEX_URL` | The Convex deployment the glue calls go to |
| `FLUE_AGENT_SECRET` | Shared secret the Convex glue functions check (`EVAL_AGENT_SECRET` and `BUILDER_SECRET` are legacy fallbacks) |
| `FLUE_ACCESS_TOKEN` | Bearer token callers must send on every route but `/health` and `/channels/*`. Required everywhere, development included: unset or blank, those routes answer 503 |
| `PORT` | Set by the host in deployed environments; 8787 by default |
| `DATABASE_URL` | Postgres conversation store. Unset means `FLUE_DEV_DB`, or else the dev store |
| `FLUE_DEV_DB` | Development only, read when `DATABASE_URL` is unset: the path of a SQLite file that keeps conversations across restarts, outside this folder. Unset means Flue's own dev store, which is deleted at every start |
| `BOAT_API_KEY`, `E2B_API_KEY` | Cloud computers: one of the two; with both, Boat is used. A Boat key needs the preset `ci` |
| `SANDBOX_PROVIDER` | Optional: the id of the provider to use when several keys are set |
| `E2B_DESKTOP_TEMPLATE` | E2B only: the template of a mate's computer |
| `TINYFISH_API_KEY` | Optional. A mate's web tools; unset means they are not offered |
| `SLACK_SIGNING_SECRET` | Verifies Slack's webhook; unset turns the Slack channel off |
| `TELEGRAM_BOT_TOKEN` | Telegram Bot API calls (not in `.env.example`) |
| `TELEGRAM_WEBHOOK_SECRET_TOKEN` | Verifies Telegram's webhook; unset turns the Telegram channel off (not in `.env.example`) |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Dispatching a mate's phone call (not in `.env.example`) |
| `E2B_DESKTOP_TEMPLATE_NAME` | Optional, E2B only: the name `scripts/build-images.ts` builds the mates' computer under |

## Checks

```bash
cd apps/agents/flue
bunx tsc --noEmit     # typecheck, must be clean
bun lint              # ESLint; no errors (there is a small warning baseline)
bun run build         # vite build, what the Docker image runs
```

This app has no test script of its own. Its tests live in the root `tests/`
folder and run from the repository root with `bun test tests`, after
`bun install` in each JS app.

## Folder map

| Path | What |
|---|---|
| `src/app.ts` | The Hono app: routes, the bearer check, `/health` |
| `src/agents/` | The agents: `mate.ts` and `micro-app-builder.ts` (the app builder for Apps) |
| `src/channels/` | Telegram, Slack and the `phone_call` tool, plus message formatting |
| `src/sandboxes/` | Cloud machines by provider, a mate's desktop and browser, an app's project, release, launch check and GitHub copy |
| `src/skills/` | One `SKILL.md` per mate plugin, mounted on demand |
| `src/glue.ts`, `src/observer.ts` | The Convex client and secret; each model turn's cost and the live reply |
| `src/providers.ts`, `src/models.ts`, `src/router.ts`, `src/routing.ts`, `src/openrouter-cost.ts` | Models through OpenRouter, the Auto default, cost per call |
| `src/mate-tools.ts`, `src/mcp-core-tools.ts`, `src/mate-channel.ts`, `src/web-tools.ts`, `src/tinyfish.ts` | A mate's tool list, plugin tools, channel conversations, web tools |
| `src/phone-protocol.ts` | The contract with the phone worker |
| `src/db.ts` | The Postgres conversation store |
| `template-app/` | The starter of every app, uploaded into each new app's sandbox |
| `design-references/` | What the app builder reads before it designs |
| `scripts/` | `build-images.ts` for the cloud computers' images, smoke and trial scripts, the Telegram webhook script |
| `convex/_generated/` | An empty generated Convex API (see Gotchas) |
| `Dockerfile`, `flue.config.ts`, `vite.config.ts` | Build and deploy config |

## Gotchas

- **Run the Convex CLI from `apps/web`, not here.** `convex/_generated/` in
  this folder is generated for an empty API and nothing in `src/` imports it.
  Glue calls use `anyApi`, so a renamed or removed Convex function is not a
  type error here; it fails at runtime.
- **Without `DATABASE_URL` or `FLUE_DEV_DB`, every restart or `.env` change loses all
  conversations and any build in flight.** The dev server also reloads when a
  source file changes, so do not edit this folder while a build you care
  about is running.
- **Without `FLUE_ACCESS_TOKEN` the server does no agent work.** Every route
  but `/health` and the chat webhooks answers 503 and the log says the
  variable is missing (`src/access.ts`). There is no bypass for development.
- **The image is built from this folder alone**, so `src/` cannot import from
  outside it, and `apps/web` cannot import from here. That is why two files
  have a twin:
  - `src/mcp-core-tools.ts` holds the same code as
    `apps/web/convex/lib/mcpCoreTools.ts`; `tests/mcp-core-tools-twin.test.mjs`
    fails if they differ. Change both together.
  - `src/phone-protocol.ts` is kept byte for byte identical to
    `apps/agents/phone/src/protocol.ts`; `tests/phone-protocol.test.mjs` fails
    if they differ. Change both together.
- **Telegram only delivers to a public HTTPS host**, so local Telegram work
  needs a tunnel. The dev server binds `127.0.0.1` and allows `.ts.net`,
  `.trycloudflare.com` and `.loca.lt` hosts (`vite.config.ts`).
- **A channel is off, not broken, when its secret is missing**: the server
  logs a warning at start and does not mount the route.
