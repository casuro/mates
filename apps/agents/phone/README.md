# Phone worker

The voice on a mate's phone line. It is a LiveKit Agents worker (Node,
`src/agent.ts`), registered under the agent name `mate-phone`, that joins one
LiveKit room per call: when someone rings a mate's number, or when a mate
rings out. The owner on their verified phone talks to their mate; anyone else
gets a receptionist that takes a message. It runs as its own service, apart
from the Flue server, so audio never waits on a mate's turn.

## How it connects

What calls it:

- **LiveKit Cloud, inbound calls.** A phone carrier (Telnyx or Plivo) sends
  each call on a mate's number to LiveKit over a SIP trunk. LiveKit's dispatch
  rule puts the caller in a room named `phone-...` and dispatches the
  `mate-phone` agent into it. The name and prefix are in `src/protocol.ts`;
  the worker registers in the last line of `src/agent.ts`.
- **Flue, outbound calls.** A mate's `phone_call` tool
  (`apps/agents/flue/src/channels/phone.ts`) creates the room and dispatches
  `mate-phone` with the job metadata `OutboundJob` (`src/protocol.ts`). The
  worker then dials the callee through LiveKit's SIP API
  (`createSipParticipant` in `src/agent.ts`), on the outbound trunk of the
  carrier that owns the mate's number.

What it calls:

- **Convex** (`src/convex.ts`, client and secret in `src/glue.ts`): the
  `*ForAgent` functions in `apps/web/convex/mates/phone.ts`, each checked
  against the shared secret. Convex says whose line it is and who is calling
  (`resolveForAgent`), checks the owner's verification code and PIN, records
  the call's start and end, and prices the usage the worker reports.
- **Flue** (`src/mate-link.ts`, through `@flue/sdk`, at `FLUE_SELF_URL`): the
  mate's HTTP conversation API, `/agents/mate/<mateId>`. The owner's words go
  in as a user turn marked `[Phone, PIN checked]`, or `[Phone]` when they set
  no PIN: only the first counts as their go-ahead for what it asks, the
  other keeps the mate's usual approval. A finished call goes in as a
  `phone.call` signal. If that report does not land, Convex sends it instead
  (`deliverReport` in `apps/web/convex/mates/phone.ts`).
- **Speech models** (`src/agent.ts`): by default the speech-to-speech model
  `openai/gpt-realtime-2.1`. With `OPENAI_API_KEY` set it goes straight to
  OpenAI; without it, through LiveKit Inference. Setting `PHONE_LLM` to a
  text model switches to a pipeline on LiveKit Inference: Deepgram
  (`deepgram/nova-3`), the model, Fish Audio (`fishaudio/s2.1-pro`). Silero
  VAD runs in the worker. LiveKit's own noise filter is not included
  (`src/noise-cancellation.ts` says how to add it).
- **LiveKit's own speech models** come with `@livekit/agents`, in the package
  `@livekit/local-inference`. The LiveKit Model License (`MODEL_LICENSE` in
  that package) allows them only together with LiveKit Agents, as here. Do not
  use them in anything else.

## Run it locally

Prerequisites: bun, Node 26 (the Docker image runs `node:26-slim`), access to
a LiveKit project, and a Flue server to talk to (see
`apps/agents/flue`; its local address is the `FLUE_SELF_URL` in
`.env.example`).

```bash
cd apps/agents/phone
bun install --frozen-lockfile
cp .env.example .env      # then uncomment and fill in the variables
bun run dev               # bundles, then runs `node dist/agent.mjs dev`
```

- `src/agent.ts` does not load `.env` itself. Only
  `scripts/setup-mate-phone.ts` does (`dotenv`). If the variables do not
  reach the worker, export them in your shell first.
- There is no port to open. The worker connects out to LiveKit and waits to
  be dispatched; to try it, ring a number that belongs to the same LiveKit
  project and Convex deployment.

### Setting up the SIP side

`scripts/setup-mate-phone.ts` wires one environment's phone line through one
carrier. It is a one-time step per environment and carrier, not part of
running the worker. On the carrier it sets up what sends every call on our
numbers to LiveKit and accepts LiveKit's outbound calls. On LiveKit it makes
the inbound trunk (shared by every carrier), an outbound trunk back to that
carrier, and the dispatch rule that gives each caller a room with the
`mate-phone` agent.

```bash
bun run scripts/setup-mate-phone.ts <dev|prod> <project>.sip.livekit.cloud [telnyx|plivo]
```

It is safe to run again: whatever exists is reused. It prints the ids to
store (`LIVEKIT_OUTBOUND_TRUNK_ID` or `LIVEKIT_OUTBOUND_TRUNK_ID_PLIVO` for
this worker; the others go to Convex). The SIP password is generated and
never printed.

## Environment variables

Local values go in `apps/agents/phone/.env` (git-ignored); deployed values are
set on the service you run it as.

| Name | What it is for | Where it is set |
|---|---|---|
| `LIVEKIT_URL` | The LiveKit project whose trunks and dispatch rule send calls here | `.env` or the service |
| `LIVEKIT_API_KEY` | LiveKit API key for that project | `.env` or the service |
| `LIVEKIT_API_SECRET` | LiveKit API secret for that project | `.env` or the service |
| `LIVEKIT_OUTBOUND_TRUNK_ID` | Outbound trunk for mates whose number is on Telnyx | `.env` or the service |
| `LIVEKIT_OUTBOUND_TRUNK_ID_PLIVO` | Outbound trunk for mates whose number is on Plivo | `.env` or the service |
| `CONVEX_URL` | The Convex deployment to query | `.env` or the service |
| `FLUE_AGENT_SECRET` | Shared secret Convex's `*ForAgent` functions check | `.env` and the service (same value as on Convex) |
| `FLUE_SELF_URL` | Base URL of the Flue server | `.env` or the service |
| `FLUE_ACCESS_TOKEN` | Bearer token sent to Flue | `.env` or the service |
| `OPENAI_API_KEY` | Optional. Sends the OpenAI speech-to-speech model to OpenAI directly instead of LiveKit Inference | `.env` or the service |
| `PHONE_LLM` | Optional. Overrides the model; a text model switches to the pipeline | `.env` or the service |
| `PHONE_VOICE` | Optional. Voice of the speech-to-speech model | `.env` or the service |
| `PHONE_STT` | Optional. Speech-to-text model for the pipeline | `.env` or the service |
| `PHONE_TTS` | Optional. Text-to-speech model for the pipeline and fixed lines | `.env` or the service |
| `PHONE_TTS_VOICE` | Optional. Voice id for `PHONE_TTS` | `.env` or the service |
| `OPENAI_SIP_TEST_NUMBER`, `OPENAI_WEBHOOK_SECRET`, `OPENAI_SIP_PORT` | Only for the test route in `src/openai-sip/`, which is off without a number | `.env` |
| `TELNYX_API_KEY` | Only for `scripts/setup-mate-phone.ts` with Telnyx | `.env` or shell |
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | Only for `scripts/setup-mate-phone.ts` with Plivo | `.env` or shell |

Which carrier new numbers are bought from (`PHONE_CARRIER`) and the carriers'
own ids are Convex variables, not this worker's; see
`src` and the scripts in this folder.

## Checks

From `apps/agents/phone`:

```bash
bunx tsc --noEmit    # typecheck (src and scripts)
bun lint             # eslint .
bun run build        # bundle to dist/agent.mjs
```

This folder has no tests of its own. Its tests live in the root `tests/`
folder and run from the repository root, after `bun install` in each JS app:

```bash
bun test tests
```

The ones that import this app: `phone-protocol.test.mjs`,
`mate-phone.test.mjs`, `mate-phone-async.test.mjs`,
`mate-phone-keypad.test.mjs`, `mate-phone-turns.test.mjs` and
`mate-phone-openai-sip.test.mjs`.

## Folder map

| Path | What it holds |
|---|---|
| `src/agent.ts` | The worker: resolves the line, picks the caller's role, runs the voice session, the tools (`ask_mate`, `check_pin`, `take_message`, `end_call`), usage and the call report |
| `src/prompt.ts` | Instructions per caller: owner, guest, verifying, outbound |
| `src/convex.ts` | The calls into Convex (`mates/phone.ts`) |
| `src/glue.ts` | The Convex client and the shared secret |
| `src/mate-link.ts` | The mate over Flue's HTTP API: `askMate`, progress lines, the call report |
| `src/protocol.ts` | What the worker and Flue agree on; a copy of Flue's `phone-protocol.ts` |
| `src/verification-keypad.ts` | Collects a code from keypad presses |
| `src/redact.ts` | Takes spoken PINs and codes out of transcripts |
| `src/openai-sip/` | A test route for one number with no LiveKit in the call, run by hand (`bun run openai-sip`) and not in the image |
| `scripts/setup-mate-phone.ts` | One-time SIP setup on the carrier and LiveKit |
| `Dockerfile`, `.dockerignore` | The worker's image |
| `.env.example` | Variable names, with comments |
| `package.json`, `bun.lock` | Scripts and pinned dependencies |
| `tsconfig.json`, `eslint.config.mjs` | Typecheck and lint config |

## Gotchas

- **`src/protocol.ts` is kept twice.** It must stay byte-for-byte identical
  to `apps/agents/flue/src/phone-protocol.ts`, and free of imports, because
  each Docker build sees only its own folder. Change both together;
  `tests/phone-protocol.test.mjs` fails if they differ.
- **No HTTP health check.** The service must not have a health check
  path: the worker serves none at `/health`.
- **`ca-certificates` in the image.** LiveKit's native client checks TLS
  against the system root store, which `node:26-slim` lacks. Without the
  package every call fails to join its room.
- **A trailing slash on `CONVEX_URL`** would 404 with no useful error, so
  `src/glue.ts` strips it. `FLUE_SELF_URL` is stripped the same way.
- **One outbound trunk per carrier.** A carrier only carries its own numbers
  as caller ID. A mate whose number is on Plivo cannot call out unless
  `LIVEKIT_OUTBOUND_TRUNK_ID_PLIVO` is set; the call fails with
  "`<name>` is not set".
- **Without `OPENAI_API_KEY`** the realtime model is metered against the
  LiveKit project's plan. When that allowance runs out, every call is
  refused with a 429.
- **The setup script and `.env`.** `dotenv` fills in the dev project's keys
  whenever the prod keys are not in the shell. The script refuses to run when
  the environment argument and `LIVEKIT_URL` disagree; keep that check.
- **Calls end after 15 minutes** (`MAX_CALL_MS`), and an outbound call rings
  for 40 seconds before it is given up (`RING_TIMEOUT_S`).
