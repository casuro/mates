import { expect, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/server";
import {
  handleAiComplete,
  handleRedeem,
  handleRoute,
  sha256Hex,
} from "../apps/web/convex/microApps/http.ts";
import {
  MAX_AI_MESSAGES,
  MAX_AI_TOKENS,
  completeForApp,
  worstCaseMicros,
} from "../apps/web/convex/microApps/platform.ts";

// The platform's HTTP API,
// driven through its plain handlers with fake
// Convex calls.

const GATEWAY_SECRET = "gateway-secret-for-tests";
const APP_TOKEN = "app-token-for-tests";
const PREVIEW_TOKEN = "preview-token-for-tests";
const STATE = "c3RhdGUtZm9yLXRlc3Rz";
const env = { MICRO_APPS_GATEWAY_SECRET: GATEWAY_SECRET };

const app = {
  appId: "app1",
  organizationId: "org1",
  createdBy: "user1",
  name: "Leave tracker",
  slug: "leave-tracker",
  status: "live",
  space: "live",
};

/** A ctx whose functions answer from `handlers`, keyed by "file:name", recording every call. */
function fakeCtx(handlers) {
  const calls = [];
  const run = (kind) => async (ref, args) => {
    const name = getFunctionName(ref);
    calls.push({ kind, name, args });
    const handler = handlers[name];
    if (!handler) throw new Error(`unexpected ${kind} ${name}`);
    return handler(args);
  };
  return {
    calls,
    runQuery: run("query"),
    runMutation: run("mutation"),
    runAction: run("action"),
    env,
    decrypt: async (cipher) => `plain:${cipher}`,
  };
}

const appTokenHandlers = (over = {}) => ({
  "microApps/platform:appByTokenHash": async ({ tokenHash }) => {
    if (tokenHash === (await sha256Hex(APP_TOKEN))) return { ...app, ...over };
    if (tokenHash === (await sha256Hex(PREVIEW_TOKEN))) return { ...app, status: "draft", ...over, space: "preview" };
    return null;
  },
});

const get = (path, auth) =>
  new Request(`https://example.convex.site${path}`, {
    headers: auth ? { authorization: `Bearer ${auth}` } : {},
  });
const post = (path, auth, body) =>
  new Request(`https://example.convex.site${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const route = {
  appId: "app1",
  name: "Leave tracker",
  status: "live",
  visibility: "private",
  origin: "https://casuro-app-leave-tracker.fly.dev",
  releaseNumber: 3,
  gatewaySecretCipher: "cipher",
  webhooks: ["/api/webhooks/ashby"],
};

// --- gateway ---------------------------------------------------------------

test("gateway routes refuse a missing or wrong secret, and refuse everyone when the server has none", async () => {
  const ctx = fakeCtx({ "microApps/apps:routeForGateway": async () => route });
  expect((await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker"))).status).toBe(401);
  expect((await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker", "nope"))).status).toBe(401);
  expect(
    (await handleRedeem(ctx, post("/api/micro-apps/handoff.redeem", "nope", { slug: "a", code: "b" }))).status,
  ).toBe(401);
  const unset = { ...ctx, env: {} };
  expect((await handleRoute(unset, get("/api/micro-apps/route?slug=leave-tracker", ""))).status).toBe(401);
  expect((await handleRoute(unset, get("/api/micro-apps/route?slug=leave-tracker", GATEWAY_SECRET))).status).toBe(401);
  expect(ctx.calls).toHaveLength(0);
});

test("route: an unknown slug is 404; a known one returns the decrypted gateway secret", async () => {
  const ctx = fakeCtx({
    "microApps/apps:routeForGateway": async ({ slug }) => (slug === "leave-tracker" ? route : null),
  });
  const missing = await handleRoute(ctx, get("/api/micro-apps/route?slug=nothing-here", GATEWAY_SECRET));
  expect(missing.status).toBe(404);

  const found = await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker", GATEWAY_SECRET));
  expect(found.status).toBe(200);
  expect(await found.json()).toEqual({
    appId: "app1",
    name: "Leave tracker",
    space: "live",
    status: "live",
    visibility: "private",
    takenDown: false,
    origin: "https://casuro-app-leave-tracker.fly.dev",
    gatewaySecret: "plain:cipher",
    trafficToken: null,
    releaseNumber: 3,
    jobPaths: [],
    webhooks: ["/api/webhooks/ashby"],
  });
  const explicit = await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker&space=live", GATEWAY_SECRET));
  expect((await explicit.json()).space).toBe("live");

  expect((await handleRoute(ctx, get("/api/micro-apps/route", GATEWAY_SECRET))).status).toBe(400);
  expect((await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker&space=staging", GATEWAY_SECRET))).status).toBe(400);
  expect(ctx.calls.some((c) => c.name === "microApps/builder:previewRoute")).toBe(false);
});

test("route with space=preview: the builder's sandbox, always private, both secrets decrypted", async () => {
  const preview = {
    appId: "app1",
    name: "Leave tracker",
    status: "live",
    origin: "https://3000-sbx.e2b.app",
    gatewaySecretCipher: "preview-cipher",
    trafficCipher: "traffic-cipher",
    webhooks: ["/api/agora/chat"],
  };
  const ctx = fakeCtx({
    "microApps/builder:previewRoute": async ({ slug }) => (slug === "leave-tracker" ? preview : null),
  });
  const found = await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker&space=preview", GATEWAY_SECRET));
  expect(found.status).toBe(200);
  expect(await found.json()).toEqual({
    appId: "app1",
    name: "Leave tracker",
    space: "preview",
    status: "live",
    visibility: "private",
    origin: "https://3000-sbx.e2b.app",
    gatewaySecret: "plain:preview-cipher",
    trafficHeaders: { "e2b-traffic-access-token": "plain:traffic-cipher" },
    trafficToken: "plain:traffic-cipher",
    releaseNumber: null,
    jobPaths: [],
    webhooks: ["/api/agora/chat"],
  });
  expect(ctx.calls.some((c) => c.name === "microApps/apps:routeForGateway")).toBe(false);

  // Kept as headers, whichever they are.
  const kept = { ...ctx, decrypt: async () => '{"cookie":"_auth=t"}' };
  expect(await (await handleRoute(kept, get("/api/micro-apps/route?slug=leave-tracker&space=preview", GATEWAY_SECRET))).json()).toMatchObject({
    trafficHeaders: { cookie: "_auth=t" },
    trafficToken: null,
  });

  // No sandbox yet: draft, no origin, no traffic headers.
  preview.status = "draft";
  preview.origin = null;
  preview.trafficCipher = null;
  const idle = await (await handleRoute(ctx, get("/api/micro-apps/route?slug=leave-tracker&space=preview", GATEWAY_SECRET))).json();
  expect(idle).toMatchObject({ status: "draft", origin: null, trafficHeaders: null, trafficToken: null, gatewaySecret: "plain:preview-cipher" });

  expect((await handleRoute(ctx, get("/api/micro-apps/route?slug=other&space=preview", GATEWAY_SECRET))).status).toBe(404);
  // A cipher that does not open is a 500 that names nothing.
  const broken = { ...ctx, decrypt: async () => { throw new Error("bad"); } };
  const res = await handleRoute(broken, get("/api/micro-apps/route?slug=leave-tracker&space=preview", GATEWAY_SECRET));
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Server error" });
});

test("handoff.redeem passes slug, space, code and state through; a used or unknown code is 404", async () => {
  const visitor = { id: "user2", email: "a@example.com", name: "A", role: "member" };
  const ctx = fakeCtx({
    "microApps/access:redeemHandoff": async ({ slug, space, code, state }) =>
      slug === "leave-tracker" && space === "live" && code === "good" && state === STATE ? { visitor } : null,
  });
  const redeem = (body) => handleRedeem(ctx, post("/api/micro-apps/handoff.redeem", GATEWAY_SECRET, body));
  const ok = await redeem({ slug: "leave-tracker", space: "live", code: "good", state: STATE });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ visitor });
  expect(ctx.calls.at(-1).args).toEqual({ slug: "leave-tracker", space: "live", code: "good", state: STATE });
  // Absent space is live, as the handoff rows record it.
  expect((await redeem({ slug: "leave-tracker", code: "good", state: STATE })).status).toBe(200);
  expect((await redeem({ slug: "leave-tracker", space: "live", code: "used", state: STATE })).status).toBe(404);
  expect((await redeem({ slug: "leave-tracker", space: "live", code: "good", state: "another-browsers-state" })).status).toBe(404);
  expect((await redeem({ slug: "leave-tracker", space: "preview", code: "good", state: STATE })).status).toBe(404);
  // A missing state never reaches the mutation.
  const calls = ctx.calls.length;
  expect((await redeem({ slug: "leave-tracker", space: "live", code: "good" })).status).toBe(400);
  expect((await redeem({ slug: "leave-tracker", space: "live", code: "good", state: "" })).status).toBe(400);
  expect((await redeem({ slug: "leave-tracker", space: "staging", code: "good", state: STATE })).status).toBe(400);
  expect((await redeem({ slug: "leave-tracker", space: "live", code: "good", state: "x".repeat(300) })).status).toBe(400);
  expect(ctx.calls.length).toBe(calls);
  const malformed = await redeem({ slug: "leave-tracker" });
  expect(malformed.status).toBe(400);
  const notJson = await handleRedeem(ctx, post("/api/micro-apps/handoff.redeem", GATEWAY_SECRET, "{"));
  expect(notJson.status).toBe(400);
});

// --- app token -------------------------------------------------------------

test("an app is found by the sha256 of its token; no token, a wrong one or a deleted app is 401, paused is 403", async () => {
  const body = { messages: [{ role: "user", content: "hi" }] };
  const ctx = fakeCtx({
    ...appTokenHandlers(),
    "microApps/platform:completeAi": async (args) => ({ ok: true, text: `ran for ${args.appId}` }),
  });
  expect((await handleAiComplete(ctx, post("/api/micro-apps/ai.complete", null, body))).status).toBe(401);
  expect((await handleAiComplete(ctx, post("/api/micro-apps/ai.complete", "wrong", body))).status).toBe(401);

  const ok = await handleAiComplete(ctx, post("/api/micro-apps/ai.complete", APP_TOKEN, body));
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ text: "ran for app1" });
  const lookup = ctx.calls.find((c) => c.name === "microApps/platform:appByTokenHash");
  expect(lookup.args.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  expect(lookup.args.tokenHash).not.toContain(APP_TOKEN);
  // Charged to the organization, under the app's creator, as the live space.
  const action = ctx.calls.find((c) => c.name === "microApps/platform:completeAi");
  expect(action.args).toMatchObject({ appId: "app1", space: "live", organizationId: "org1", userId: "user1" });

  // The preview token is the same app's, in the preview space.
  const preview = await handleAiComplete(ctx, post("/api/micro-apps/ai.complete", PREVIEW_TOKEN, body));
  expect(preview.status).toBe(200);
  expect(ctx.calls.filter((c) => c.name === "microApps/platform:completeAi").at(-1).args).toMatchObject({ appId: "app1", space: "preview" });

  const deleted = fakeCtx(appTokenHandlers({ status: "deleted" }));
  expect((await handleAiComplete(deleted, post("/api/micro-apps/ai.complete", APP_TOKEN, body))).status).toBe(401);
  const paused = fakeCtx(appTokenHandlers({ status: "paused" }));
  expect((await handleAiComplete(paused, post("/api/micro-apps/ai.complete", APP_TOKEN, body))).status).toBe(403);
  // Taken down: the published app may not spend either; its preview still may, so it can be put right.
  const takenDown = fakeCtx({ ...appTokenHandlers({ takenDown: true }), "microApps/platform:completeAi": () => ({ ok: true, text: "hi" }) });
  expect((await handleAiComplete(takenDown, post("/api/micro-apps/ai.complete", APP_TOKEN, body))).status).toBe(403);
  expect((await handleAiComplete(takenDown, post("/api/micro-apps/ai.complete", PREVIEW_TOKEN, body))).status).toBe(200);
});

test("ai.complete: message count, size and maxTokens are limited before any call", async () => {
  const ctx = fakeCtx({
    ...appTokenHandlers(),
    "microApps/platform:completeAi": async () => ({ ok: true, text: "x" }),
  });
  const send = (body) => handleAiComplete(ctx, post("/api/micro-apps/ai.complete", APP_TOKEN, body));
  expect((await send({ messages: [] })).status).toBe(400);
  expect((await send({ messages: [{ role: "tool", content: "x" }] })).status).toBe(400);
  const many = Array.from({ length: MAX_AI_MESSAGES + 1 }, () => ({ role: "user", content: "x" }));
  expect((await send({ messages: many })).status).toBe(400);
  expect((await send({ messages: [{ role: "user", content: "x".repeat(40_000) }] })).status).toBe(400);
  expect((await send({ messages: [{ role: "user", content: "x" }], maxTokens: -1 })).status).toBe(400);
  expect(ctx.calls.filter((c) => c.kind === "action")).toHaveLength(0);

  expect((await send({ messages: [{ role: "user", content: "x" }], maxTokens: 100_000 })).status).toBe(200);
  expect(ctx.calls.find((c) => c.kind === "action").args.maxTokens).toBe(MAX_AI_TOKENS);
});

test("ai.complete passes a refusal's status through", async () => {
  const ctx = fakeCtx({
    ...appTokenHandlers(),
    "microApps/platform:completeAi": async () => ({ ok: false, status: 402, error: "Out of credits" }),
  });
  const res = await handleAiComplete(ctx, post("/api/micro-apps/ai.complete", APP_TOKEN, { messages: [{ role: "user", content: "x" }] }));
  expect(res.status).toBe(402);
  expect(await res.json()).toEqual({ error: "Out of credits" });
});

// --- the AI work -----------------------------------------------------------

const aiRequest = {
  appId: "app1",
  organizationId: "org1",
  userId: "user1",
  messages: [{ role: "user", content: "Summarise this" }],
};

/** A ctx whose reservations are kept in `day`, under `cap`. */
function aiCtx({ cap = 2_000_000, spent = 0, canSpend = true, refusal = null } = {}) {
  const day = { aiMicros: spent };
  const ctx = fakeCtx({
    "microApps/platform:ownerCanSpend": async () =>
      canSpend ? { ok: true } : { ok: false, reason: "Out of credits. Credits are managed under Settings > Billing." },
    "microApps/platform:modelRefusal": async () => refusal,
    "microApps/usage:reserveAi": async ({ micros }) => {
      if (day.aiMicros + micros > cap) return false;
      day.aiMicros += micros;
      return true;
    },
    "microApps/usage:settleAi": async ({ reserved, actual }) => {
      day.aiMicros += actual - reserved;
      return null;
    },
  });
  ctx.day = day;
  return ctx;
}

const fakeComplete = (calls) => async (_ctx, args) => {
  calls.push(args);
  return { content: "done", parsed: null, toolCalls: null, model: "openai/gpt-4o-mini", usage: { cost: 0.0025 } };
};

test("a call runs under apps.ai for the organization, reserving its worst case and settling to what it cost", async () => {
  const ctx = aiCtx();
  const calls = [];
  const result = await completeForApp(ctx, { ...aiRequest, maxTokens: 50_000 }, { complete: fakeComplete(calls) });
  expect(result).toEqual({ ok: true, text: "done" });
  expect(calls[0]).toMatchObject({ siteKey: "apps.ai", organizationId: "org1", userId: "user1", maxTokens: MAX_AI_TOKENS });
  const reserve = ctx.calls.find((c) => c.name === "microApps/usage:reserveAi");
  expect(reserve.args).toEqual({ appId: "app1", space: "live", micros: worstCaseMicros(undefined, aiRequest.messages, MAX_AI_TOKENS) });
  const settle = ctx.calls.find((c) => c.name === "microApps/usage:settleAi");
  expect(settle.args).toMatchObject({ appId: "app1", space: "live", reserved: reserve.args.micros, actual: 2500 });
  expect(ctx.day.aiMicros).toBe(2500);
  // Reserved before the call, settled after it.
  const order = ctx.calls.map((c) => c.name);
  expect(order.indexOf("microApps/usage:reserveAi")).toBeLessThan(order.indexOf("microApps/usage:settleAi"));
});

test("the worst case: the catalog price of the input, from its characters, and all of maxTokens", () => {
  const messages = [{ role: "system", content: "x".repeat(30) }, { role: "user", content: "y".repeat(270) }];
  // 300 characters is 100 tokens at three a token, plus 8 a message.
  expect(worstCaseMicros("google/gemini-3.7-flash", messages, 1000)).toBe(Math.ceil(116 * 0.75 + 1000 * 3.75));
  // No model, or the router: at least what any named model would cost.
  const named = worstCaseMicros("google/gemini-3.7-flash", messages, 1000);
  expect(worstCaseMicros(undefined, messages, 1000)).toBeGreaterThanOrEqual(named);
  expect(worstCaseMicros("casuro/auto", messages, 1000)).toBe(worstCaseMicros(undefined, messages, 1000));
  expect(worstCaseMicros("z-ai/glm-5.3-flash", messages, 1000)).toBeLessThan(named);
});

test("a call that would pass the day's cap is 402, and the model is never called", async () => {
  const calls = [];
  const worst = worstCaseMicros(undefined, aiRequest.messages, 1024);
  const ctx = aiCtx({ cap: worst - 1 });
  const capped = await completeForApp(ctx, aiRequest, { complete: fakeComplete(calls) });
  expect(capped).toMatchObject({ ok: false, status: 402 });
  expect(calls).toHaveLength(0);
  expect(ctx.calls.some((c) => c.name === "microApps/usage:settleAi")).toBe(false);
  expect(ctx.day.aiMicros).toBe(0);
});

test("a preview call reserves on the preview space", async () => {
  const ctx = aiCtx();
  const result = await completeForApp(ctx, { ...aiRequest, space: "preview" }, { complete: fakeComplete([]) });
  expect(result.ok).toBe(true);
  for (const name of ["microApps/usage:reserveAi", "microApps/usage:settleAi"]) {
    expect(ctx.calls.find((c) => c.name === name).args.space).toBe("preview");
  }
});

test("an owner out of credits is 402, and nothing is reserved or spent", async () => {
  const calls = [];
  const ctx = aiCtx({ canSpend: false });
  const result = await completeForApp(ctx, aiRequest, { complete: fakeComplete(calls) });
  expect(result.ok).toBe(false);
  expect(result.status).toBe(402);
  expect(result.error).toContain("Out of credits");
  expect(calls).toHaveLength(0);
  expect(ctx.calls.some((c) => c.name === "microApps/usage:reserveAi")).toBe(false);
});

test("a model the catalog does not know is refused; one the organization has not enabled is refused; the router, not offered here, runs as the site's own model", async () => {
  const calls = [];
  const unknown = await completeForApp(aiCtx(), { ...aiRequest, model: "made-up/model-9" }, { complete: fakeComplete(calls) });
  expect(unknown).toMatchObject({ ok: false, status: 400 });

  const off = await completeForApp(aiCtx({ refusal: "GPT-4o is not enabled for this organization" }), { ...aiRequest, model: "openai/gpt-4o" }, {
    complete: fakeComplete(calls),
  });
  expect(off).toMatchObject({ ok: false, status: 400, error: "GPT-4o is not enabled for this organization" });
  expect(calls).toHaveLength(0);

  const auto = await completeForApp(aiCtx(), { ...aiRequest, model: "casuro/auto" }, { complete: fakeComplete(calls) });
  expect(auto.ok).toBe(true);
  expect(calls[0].modelOverride).toBeUndefined();
});

test("a provider's 429 is the app's 429; other failures are 502; either way the reservation is given back", async () => {
  const ctx = aiCtx();
  const limited = await completeForApp(ctx, aiRequest, {
    complete: async () => {
      throw new Error("OpenRouter error for apps.ai (x): 429 Too Many Requests");
    },
  });
  expect(limited).toMatchObject({ ok: false, status: 429 });
  const broken = await completeForApp(ctx, aiRequest, {
    complete: async () => {
      throw new Error("boom");
    },
  });
  expect(broken).toMatchObject({ ok: false, status: 502 });
  const settles = ctx.calls.filter((c) => c.name === "microApps/usage:settleAi");
  expect(settles.map((c) => c.args.actual)).toEqual([0, 0]);
  expect(ctx.day.aiMicros).toBe(0);
});
