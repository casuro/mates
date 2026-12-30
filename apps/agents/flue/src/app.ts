import "./env";
// Before ./providers: it wraps fetch so every OpenRouter call asks for its
// own cost, which is what the ledger records.
import "./openrouter-cost";
import "./providers";
import "./observer";
import { createAgentRouter } from "@flue/runtime/routing";
import { Hono } from "hono";
import { requireAccessToken } from "./access";
import { Mate, MATE_FALLBACK_MODEL, prepareMateTurn } from "./agents/mate";
import { MicroAppBuilder, MICRO_APP_BUILDER_FALLBACK_MODEL, prepareBuilderTurn, refreshPreviewEnv, stopBuilderSandbox, wakeBuilderPreview } from "./agents/micro-app-builder";
import { startRelease } from "./sandboxes/app-release";
import { startLaunchCheck } from "./sandboxes/app-launch-check";
import { saveVersion, type SaveJob } from "./sandboxes/app-save";
import { startGithubPush } from "./sandboxes/app-github";
import { chatsDelete } from "./chat-delete";
import { deleteDesktop } from "./sandboxes/desktop";
import { machines } from "./sandboxes/providers";
import { prepareOnSend } from "./prepared-turns";
import { channel as telegram } from "./channels/telegram";
import { channel as slack } from "./channels/slack";
import { registerEditionRoutes } from "./edition-routes";
import { placeCall, type CallAsk } from "./channels/phone";
import { recordSteps, stepsFor } from "./steps";

// Every agent's steps, the lead's and its sub-agents', recorded from startup
// for the lanes an owner watches.
recordSteps();

const app = new Hono();

// Callers are servers only: the Convex dispatch and the Casuro Next.js
// proxy (src/app/api/flue/*), which fronts mates and the app builder for
// browsers. All send the bearer token; there is no
// CORS surface because no browser talks to this server directly.

// One static bearer token shared with Casuro (FLUE_ACCESS_TOKEN), required
// on every route but /health and the chat webhooks under /channels; without
// it those routes are refused (./access.ts).
app.use("*", requireAccessToken());

// The steps one agent instance took, its sub-agents' included, oldest first.
// The instance id is the conversation's (a mate's id for its own chat);
// whether the caller may read it is the web app's proxy to decide.
app.get("/runs/:instanceId/steps", async (c) =>
  c.json({ steps: await stepsFor(c.req.param("instanceId")) }, 200, { "Cache-Control": "no-store" }),
);

// A send's model is settled before the runtime admits it (./prepared-turns.ts).
app.post("/agents/mate/:id", prepareOnSend(prepareMateTurn));
app.post("/agents/micro-app-builder/:id", prepareOnSend(prepareBuilderTurn));

app.route("/agents/mate", createAgentRouter(Mate));
app.route("/agents/micro-app-builder", createAgentRouter(MicroAppBuilder));

// What this edition serves besides (edition-routes.ts).
registerEditionRoutes(app);

// An app's release (sandboxes/app-release.ts), started by the platform's
// release mutation. Building an image takes minutes, so it is answered at
// once; the job reports each step to Convex through reportRelease.
app.post("/jobs/micro-app-release", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { releaseId?: unknown };
  if (typeof body.releaseId !== "string" || !body.releaseId) return c.json({ error: "releaseId is required" }, 400);
  if (!startRelease(body.releaseId)) return c.json({ started: false, reason: "this release is already running" }, 409);
  return c.json({ started: true }, 202);
});

// An app builder's preview, woken and kept alive by the builder page while
// its owner has it open (wakeBuilderPreview). The web app's proxy checks
// that the caller manages the app. Starting a sandbox takes up to a minute,
// and the answer waits for it, so the page knows when to reload its frame.
app.post("/jobs/micro-app-preview", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: unknown };
  if (typeof body.sessionId !== "string" || !body.sessionId) return c.json({ error: "sessionId is required" }, 400);
  try {
    return c.json({ state: await wakeBuilderPreview(body.sessionId) }, 200, { "Cache-Control": "no-store" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[apps] preview wake failed", body.sessionId, message);
    return c.json({ error: message }, 502);
  }
});

// A preview value was set or deleted (convex microApps/secrets.ts,
// refreshPreview): a running preview takes it at once.
app.post("/jobs/micro-app-preview-env", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: unknown };
  if (typeof body.sessionId !== "string" || !body.sessionId) return c.json({ error: "sessionId is required" }, 400);
  try {
    return c.json({ state: await refreshPreviewEnv(body.sessionId) }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[apps] preview values not refreshed", body.sessionId, message);
    return c.json({ error: message }, 502);
  }
});

// An app was deleted (convex microApps/provision.ts, teardown): its builder's
// sandbox is killed and no other is opened for it. The turn under way is
// aborted by the platform with the agent's own /abort. Works after a
// restart too, from the sandbox id the platform kept.
app.post("/jobs/micro-app-stop", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: unknown; sandboxId?: unknown };
  if (typeof body.sessionId !== "string" || !body.sessionId) return c.json({ error: "sessionId is required" }, 400);
  try {
    await stopBuilderSandbox(body.sessionId, typeof body.sandboxId === "string" ? body.sandboxId : null);
    return c.json({ state: "stopped" }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[apps] builder of a deleted app not stopped", body.sessionId, message);
    return c.json({ error: message }, 502);
  }
});

// An app's check before it opens to the public (sandboxes/app-launch-check.ts),
// started by the platform when its owner makes it public or a public app
// is updated. Answered at once; reports through publicApps.reportCheck.
app.post("/jobs/micro-app-launch-check", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { appId?: unknown; commit?: unknown };
  if (typeof body.appId !== "string" || !body.appId || typeof body.commit !== "string" || !/^[0-9a-f]{40}$/.test(body.commit)) {
    return c.json({ error: "appId and a full commit are required" }, 400);
  }
  if (!startLaunchCheck(body.appId, body.commit)) return c.json({ started: false, reason: "this check is already running" }, 409);
  return c.json({ started: true }, 202);
});

// An app's mirror to its owner's GitHub (sandboxes/app-github.ts), started
// by the platform after a commit, a release, a connect or a Try again.
// Answered at once; a request during a push makes one more push after it.
app.post("/jobs/micro-app-github-push", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { appId?: unknown };
  if (typeof body.appId !== "string" || !body.appId) return c.json({ error: "appId is required" }, 400);
  void startGithubPush(body.appId);
  return c.json({ started: true }, 202);
});

// A version of an app made outside its sandbox: one sent from a Mac, or an
// earlier one restored (sandboxes/app-save.ts). The platform waits for the
// answer, and records the version itself. The addresses are signed for a
// few minutes, so none is logged.
app.post("/jobs/micro-app-save", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<SaveJob>;
  const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
  if ((body.kind !== "save" && body.kind !== "restore") || !text(body.bundleUrl) || !text(body.putUrl) || !text(body.commit) || !(body.parent === null || text(body.parent))) {
    return c.json({ error: "kind, bundleUrl, putUrl, parent and commit are required" }, 400);
  }
  try {
    return c.json(await saveVersion(body as SaveJob), 200, { "Cache-Control": "no-store" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[apps] version not checked", body.commit, message);
    return c.json({ error: "The version could not be checked" }, 502);
  }
});

// A call from a mate at work on its owner's Mac (convex/mates/phoneFromMac.ts,
// which checks the owner and asks once for each call): placed the way the
// phone_call tool does.
app.post("/jobs/mate-phone-call", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<CallAsk & { mateId: string; ring: string }>;
  const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  const { mateId, ring, to, reason, briefing, initiative } = body;
  if (!text(mateId) || !text(ring) || !/^[0-9a-f-]{36}$/.test(ring) || !text(to) || !text(reason) || !text(briefing) || (initiative !== "owner" && initiative !== "mine")) {
    return c.json({ error: "mateId, ring, to, reason, briefing and initiative are required" }, 400);
  }
  try {
    return c.json(await placeCall(mateId, { to, reason, briefing, initiative }, async (_name, work) => await work(), ring));
  } catch (error) {
    console.error("[phone] a call from a Mac may not have been placed", mateId, error instanceof Error ? error.message : String(error));
    return c.json({ error: "The call may not have been placed" }, 502);
  }
});

// An account was deleted (convex mates/leaving.ts, forget): its conversations
// go for good (chat-delete.ts).
app.post("/jobs/chats-delete", chatsDelete({ mate: Mate, "micro-app-builder": MicroAppBuilder }));

// Somebody was removed, or deleted their account (convex mates/leaving.ts):
// the computer their mates shared is deleted, after their turns were stopped.
app.post("/jobs/mate-computer-delete", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { key?: unknown; sandboxId?: unknown };
  if (typeof body.key !== "string" || !body.key) return c.json({ error: "key is required" }, 400);
  try {
    await deleteDesktop(body.key, typeof body.sandboxId === "string" ? body.sandboxId : null);
    return c.json({ state: "deleted" }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[desktop] a computer whose owner is gone was not deleted", body.key, message);
    return c.json({ error: message }, 502);
  }
});

// Once a day (convex mates/machines.ts): keeps the paused computers and
// images a provider would delete after some days. It can take hours, so it
// is answered at once.
app.post("/jobs/renew-machines", (c) => {
  void machines.renew();
  return c.json({ started: true }, 202);
});

// Telegram calls this one, so it sits outside the bearer token (./access.ts
// leaves /channels open).
// It is not open: @flue/telegram rejects any request whose
// X-Telegram-Bot-Api-Secret-Token (Telegram's own header name) does not
// match ours before the body is parsed, and the chat still has to be linked
// to a mate to reach one.
//
// Mounted only when Telegram is configured. Everything else here has to keep
// working on a deployment that has never set the variables.
if (telegram) {
  app.route("/channels/telegram", telegram.route());
} else {
  console.warn(
    "[telegram] TELEGRAM_WEBHOOK_SECRET_TOKEN is not set; the Telegram channel is off",
  );
}
// Slack likewise: its signature is checked on every request, and the route
// exists only where there is a signing secret to check it with.
if (process.env.SLACK_SIGNING_SECRET) {
  app.route("/channels/slack", slack);
} else {
  console.warn("[slack] SLACK_SIGNING_SECRET is not set; the Slack channel is off");
}

app.get("/health", (c) =>
  c.json({
    ok: true,
    builderFallbackModel: MICRO_APP_BUILDER_FALLBACK_MODEL,
    mateFallbackModel: MATE_FALLBACK_MODEL,
  })
);

export default app;
