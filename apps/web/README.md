# Mates web app

A Next.js 16 app (`src/`) and its Convex backend (`convex/`), deployed
together. People sign in with a password or their team's own provider
(`convex/ownerSession.ts`, `convex/team/`); the Convex `memberships` table decides what a
signed-in person can access.

## Run it locally

```bash
bun install --frozen-lockfile
bunx convex dev   # pushes convex/ to your deployment and writes its address
bun dev           # http://localhost:3000
```

Mates and the app builder also need the agents server in
[`apps/agents/flue`](../agents/flue/README.md). Without `FLUE_EVAL_URL` the
app looks for it at `http://localhost:8787`.

## Environment variables

| Names | What they are for | Where |
|---|---|---|
| `CONVEX_DEPLOYMENT`, `NEXT_PUBLIC_CONVEX_URL` | The Convex deployment | web |
| `NEXT_PUBLIC_BASE_APP_URL` | This app's public address, used in links and emails | web, Convex |
| `SERVER_PASSWORD_HASH`, `SERVER_TOKEN_KEY`, `SERVER_TOKEN_JWKS` | The first admin's password from `SERVER_PASSWORD`, if there is one, as a hash, read only until they have an account; and the key that signs people in. `scripts/self-host-setup.mjs` makes them, and `ONE_TIME_PASSWORD_HASH` while nobody is here | Convex |
| `OWNER_NAME`, `OWNER_EMAIL` | With `SERVER_PASSWORD`: what the first admin is called (optional), and the email they sign in with (needed) | Convex |
| `FLUE_EVAL_URL`, `FLUE_EVAL_TOKEN` | The agents server and its bearer token | web, Convex |
| `FLUE_AGENT_SECRET` | Shared by the web app, the agents and Convex; the same value everywhere | web, Convex, agents |
| `OPENROUTER_API_KEY` | Every text model | web, Convex |
| `OPENAI_API_KEY` | Optional: voice calls | web, Convex |
| `AI_KEY_ENC_SECRET` | Encrypts keys an organization stores | Convex |
| `RESEND_API_KEY`, `EMAIL_FROM` | Optional: email | Convex |
| `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_PRIVACY_URL` | The addresses shown in emails and pages | web, Convex |
| `FIRECRAWL_API_KEY` | Optional: reads a logo off an organization's website | Convex |
| `GITHUB_MATE_CLIENT_ID`, `SLACK_CLIENT_ID`, `GOOGLE_MATE_CLIENT_ID` | Optional: plugins, with their secrets in Convex | web, Convex |
| `TELEGRAM_BOT_USERNAME`, `PHONE_CARRIER`, `PHONE_CALL_ROUTE`, `PLIVO_*`, `TELNYX_*` | Optional: Telegram and phone numbers | Convex |

## Checks

From this folder: `bunx tsc --noEmit`, `bun lint`, `bun run build`. From the
repository root: `bun test tests`.
