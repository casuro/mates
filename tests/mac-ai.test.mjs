import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { complete, makeToken, models, names, open, openBuilder } from "../apps/web/convex/mates/mac.ts";
import { internal } from "../apps/web/convex/_generated/api.js";
import { MODEL_CALLER } from "../apps/web/convex/lib/instance.ts";
import { backend } from "./micro-apps-db.mjs";

// The AI behind Wingmate in the Mac app (convex/mates/mac.ts): who gets a token and what it opens, what is
// handed to the provider and back, and what it costs whom. The provider is a stand-in; the database is the real handlers'.

const ENV = { FLUE_AGENT_SECRET: "glue", OPENROUTER_API_KEY: "or-key", CONVEX_SITE_URL: "https://x.convex.site" };
const before = {}, realFetch = globalThis.fetch;
beforeEach(() => { for (const k in ENV) { before[k] = process.env[k]; process.env[k] = ENV[k]; } });
afterEach(() => { setSystemTime(); globalThis.fetch = realFetch; for (const k in ENV) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; });

const PICTURE = "data:image/jpeg;base64,/9j/4AAQ";
// What Freefall's openai-compatible provider sends (providers/openai_compatible.py, build_payload).
const STEP = {
  model: "mates/mac-planner", stream: true, max_tokens: 600, temperature: 0.2, stream_options: { include_usage: true },
  messages: [{ role: "system", content: "The rules." }, { role: "user", content: [{ type: "image_url", image_url: { url: PICTURE } }, { type: "text", text: "Open Notes" }] }],
};
// As OpenRouter states a call on our own OpenAI key: no price of its own, the provider's beside it.
const USAGE = { prompt_tokens: 5000, completion_tokens: 100, total_tokens: 5100, cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.00055 }, prompt_tokens_details: { cached_tokens: 1800 } };

function world() {
  const w = backend();
  const now = Date.now();
  const orgs = ["Acme", "Other"].map((name) => {
    const org = w.add("organizations", { name });
    w.add("billingPeriods", { organizationId: org._id, status: "active", plan: "start", billingInterval: "trial", startDate: now, endDate: now + 1e9 });
    return org;
  });
  const [user, stranger] = [["ann", orgs[0]], ["bob", orgs[1]]].map(([clerkId, org]) => {
    const u = w.add("users", { clerkId, email: `${clerkId}@acme.test` });
    w.add("memberships", { orgId: org._id, userId: u._id, status: "active", role: "member" });
    return u;
  });
  const ask = (token, body = STEP) => complete(w.ctx, new Request("https://x.convex.site/api/mac-ai/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { ...w, org: orgs[0], other: orgs[1], user, stranger, ask, token: async () => (await w.call(open, { organizationId: orgs[0]._id }, "ann")).token };
}
function provider(answer) {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), auth: init.headers.Authorization, headers: init.headers, body: JSON.parse(init.body) }); return answer(); };
  return calls;
}
const event = (e) => `data: ${JSON.stringify(e)}\n\n`;
const said = (content) => event({ id: "gen-1", choices: [{ delta: { content } }] });
/** A stream in the pieces given, each when it is let go. */
function stream(pieces) {
  let n = 0;
  return () => new Response(new ReadableStream({ async pull(c) { if (n < pieces.length) { const p = await pieces[n++]; c.enqueue(typeof p === "string" ? new TextEncoder().encode(p) : p); } else c.close(); } }), { headers: { "content-type": "text/event-stream" } });
}
const whole = () => stream([said("press #4"), event({ id: "gen-1", choices: [], usage: USAGE }), "data: [DONE]\n\n"]);
const refusal = async (res) => { const { error } = await res.json(); expect(error).toMatchObject({ message: expect.any(String), type: expect.any(String), code: expect.any(String) }); return [res.status, error.code]; };

test("a member gets an address, a token and the two names, for an hour", async () => {
  const w = world(), got = await w.call(open, { organizationId: w.org._id }, "ann");
  expect(got).toMatchObject({ baseUrl: "https://x.convex.site/api/mac-ai/v1", planner: "mates/mac-planner", quick: "mates/mac-quick" });
  expect(got.expiresAt - Date.now()).toBeGreaterThan(3_590_000);
  const list = await names(new Request("https://x", { headers: { authorization: `Bearer ${got.token}` } }));
  expect((await list.json()).data.map((m) => m.id)).toEqual(["mates/mac-planner", "mates/mac-quick"]);
  expect((await names(new Request("https://x"))).status).toBe(401);
});

test("no token for another organization, a signed-out app, or somebody suspended", async () => {
  const w = world();
  await expect(w.call(open, { organizationId: w.other._id }, "ann")).rejects.toThrow("You cannot use this organization");
  await expect(w.call(open, { organizationId: w.org._id }, null)).rejects.toThrow("You cannot use this organization");
  const poor = world();
  poor.rows("users").forEach((u) => (u.suspendedAt = 1));
  await expect(poor.call(open, { organizationId: poor.org._id }, "ann")).rejects.toThrow(/suspended/);
});

test("a step is handed on with its picture, streamed as it comes, and is one row on the ledger", async () => {
  const w = world();
  let go;
  const calls = provider(stream([said("press #4"), new Promise((r) => (go = r)), "data: [DONE]\n\n"]));
  const res = await w.ask(await w.token());
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const reader = res.body.getReader(), text = new TextDecoder();
  let heard = "";
  while (!heard.includes("press #4")) heard += text.decode((await reader.read()).value);
  expect(w.rows("aiCostEvents")[0].status).toBe("attempted"); // heard before the rest was there
  // The price comes cut in two, in the middle of a letter of several bytes.
  const last = new TextEncoder().encode(event({ id: "gen-1", choices: [{ delta: { content: "é" } }], usage: USAGE }));
  go(last);
  for (let r; !(r = await reader.read()).done; ) heard += text.decode(r.value);
  expect(heard).toBe(`${said("press #4")}${event({ id: "gen-1", choices: [{ delta: { content: "é" } }], usage: USAGE })}data: [DONE]\n\n`);

  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/chat/completions", auth: "Bearer or-key" });
  expect(calls[0].headers["X-Title"]).toBe(MODEL_CALLER ? `${MODEL_CALLER.name} Wingmate` : undefined);
  expect(calls[0].body).toEqual({
    model: "openai/gpt-6.1-terra", stream: true, max_tokens: 600, reasoning: { effort: "none" }, usage: { include: true }, messages: STEP.messages,
  });
  expect(w.rows("aiCostEvents")).toHaveLength(1);
  expect(w.rows("aiCostEvents")[0]).toMatchObject({
    organizationId: w.org._id, userId: w.user._id, siteKey: "mac.planner", costCategory: "Mates", provider: "openrouter", model: "openai/gpt-6.1-terra",
    status: "completed", costStatus: "provider_reported", costMicros: 550, inputTokens: 5000, outputTokens: 100, cacheReadTokens: 1800, providerRequestId: "gen-1",
  });
});

test("a character cut between two pieces arrives whole", async () => {
  const w = world(), all = new TextEncoder().encode(said("é") + event({ usage: USAGE }) + "data: [DONE]\n\n"), at = all.indexOf(0xc3) + 1;
  provider(stream([all.slice(0, at), all.slice(at)]));
  expect(await (await w.ask(await w.token())).text()).toBe(new TextDecoder().decode(all));
  expect(w.rows("aiCostEvents")[0].costMicros).toBe(550);
});

test("a question without a stream is answered whole, on its own site", async () => {
  const w = world(), calls = provider(() => Response.json({ id: "gen-2", model: "anthropic/claude-haiku-5.5", choices: [{ message: { content: "{}" } }], usage: { ...USAGE, cost: 0.0001, is_byok: false } }));
  const res = await w.ask(await w.token(), { model: "mates/mac-quick", messages: [{ role: "user", content: "Is it done?" }], max_tokens: 99_999 });
  expect(await res.json()).toMatchObject({ model: "mates/mac-quick", choices: [{ message: { content: "{}" } }] });
  expect(calls[0].body).toMatchObject({ model: "anthropic/claude-haiku-5.5", stream: false, max_tokens: 2000, reasoning: { effort: "none" } });
  expect(calls[0].body).not.toHaveProperty("temperature");
  expect(w.rows("aiCostEvents")[0]).toMatchObject({ siteKey: "mac.quick", costMicros: 100, status: "completed" });
});

// OpenRouter's list as it is served, read by the registry's own sync into the same database.
const DAY = 86_400, NOW = 1_798_000_000;
const listing = (id, days, { efforts = ["high", "low", "none"], mandatory = false, inputs = ["text", "image"], outputs = ["text"], price = "0.000001" } = {}) => ({
  id, name: `Maker: ${id.split("/")[1]}`, created: NOW - days * DAY, architecture: { input_modalities: inputs, output_modalities: outputs },
  pricing: { prompt: price, completion: "0.000005" }, supported_parameters: ["reasoning"], reasoning: { mandatory, supported_efforts: efforts },
});
const TERRA = listing("openai/gpt-6.1-terra", 60), HAIKU = listing("anthropic/claude-haiku-5.5", 80), OPUS = listing("anthropic/claude-opus-5.5", 90, { mandatory: true, efforts: ["max", "high", "low"] });
const registry = async (w, data, status = 200) => {
  globalThis.fetch = async (url) => (String(url).startsWith("https://openrouter.ai/api/v1/models") ? Response.json({ data }, { status }) : new Response("", { status: 500 }));
  await new Promise((r) => setTimeout(r, 2)); // a later sync has a later time
  return await w.ctx.runAction(internal.ai.models.sync, {});
};
const ids = async (w) => (await w.call(models, {})).map((m) => m.id);

test("the models are the registry's: a new one appears, an older one and one withdrawn go", async () => {
  const w = world();
  expect(await w.call(models, {})).toEqual([{ id: TERRA.id, name: "GPT-6.1 Terra" }]); // before the first read
  await registry(w, [HAIKU, OPUS, TERRA]);
  expect(await ids(w)).toEqual([TERRA.id, HAIKU.id, OPUS.id]);
  const next = listing("anthropic/claude-opus-5.6", 1, { mandatory: true, efforts: ["high", "low"] });
  await registry(w, [HAIKU, OPUS, TERRA, next]);
  expect(await w.call(models, {})).toEqual([{ id: TERRA.id, name: "GPT-6.1 Terra" }, { id: next.id, name: "claude-opus-5.6" }, { id: HAIKU.id, name: "claude-haiku-5.5" }]);
  await registry(w, [TERRA, next]);
  expect(await ids(w)).toEqual([TERRA.id, next.id]);
  // The default gives way only when it is gone, to its own family first.
  await registry(w, [next, listing("openai/gpt-7-terra", 2), listing("openai/gpt-7-sol", 1)]);
  expect(await ids(w)).toEqual(["openai/gpt-7-terra", next.id, "openai/gpt-7-sol"]);
});

test("variants, special editions, old families and models that do not fit stay out", async () => {
  const w = world();
  await registry(w, [TERRA,
    listing("anthropic/claude-opus-5.6:batch", 1), listing("openai/gpt-6.2-sol-pro", 1), listing("anthropic/claude-mythos-5.2", 1), listing("newcomer/seer-1", 1), listing("google/gemini-4-neon", 1),
    listing("openai/gpt-6.2-blind", 1, { inputs: ["text"] }), listing("openai/gpt-6-paint", 1, { outputs: ["image", "text"] }), listing("openai/gpt-6-mute", 1, { efforts: null }),
    listing("openai/gpt-6-free", 1, { price: "0" }), listing("openai/gpt-5.4-nano", 300)]);
  expect(await ids(w)).toEqual([TERRA.id]);
});

test("a failed or empty read keeps the last good list", async () => {
  const w = world();
  await registry(w, [HAIKU, TERRA]);
  await expect(registry(w, [HAIKU], 503)).rejects.toThrow("503");
  await expect(registry(w, [])).rejects.toThrow("no models");
  expect(await ids(w)).toEqual([TERRA.id, HAIKU.id]);
});

test("a step runs on the model picked, thinking as little as it can, and a question stays on its own", async () => {
  const w = world(), opened = async (model) => (await w.call(open, { organizationId: w.org._id, model }, "ann")).token;
  const reply = () => stream([event({ id: "gen-3", usage: { ...USAGE, cost: 0.0002, is_byok: false } })])();
  const ran = async (token, body = STEP) => { const calls = provider(reply); await (await w.ask(token, body)).text(); return calls[0].body; };
  await registry(w, [HAIKU, OPUS, TERRA]);

  // Its thinking can be off; its rules are marked for the cache; its price is its own.
  const haiku = await opened(HAIKU.id);
  expect(await ran(haiku)).toEqual({
    model: HAIKU.id, stream: true, max_tokens: 600, reasoning: { effort: "none" }, usage: { include: true },
    messages: [{ role: "system", content: [{ type: "text", text: "The rules.", cache_control: { type: "ephemeral" } }] }, STEP.messages[1]],
  });
  expect(w.rows("aiCostEvents")[0]).toMatchObject({ siteKey: "mac.planner", model: HAIKU.id, costStatus: "provider_reported", costMicros: 200 });

  // It always thinks: the least it takes, and room for it beside the answer.
  const opus = await opened(OPUS.id);
  expect(await ran(opus)).toMatchObject({ model: OPUS.id, reasoning: { effort: "low" }, max_tokens: 4600 });
  expect(w.rows("aiCostEvents").at(-1)).toMatchObject({ siteKey: "mac.planner", model: OPUS.id, costStatus: "provider_reported", costMicros: 200 });
  expect(await ran(opus, { ...STEP, model: "mates/mac-quick" })).toMatchObject({ model: HAIKU.id, reasoning: { effort: "none" }, max_tokens: 600 });

  // Never served, not one of ours, and a token from before there was a choice.
  const holder = { organizationId: w.org._id, userId: w.user._id, expiresAt: Date.now() + 1e6 };
  for (const token of [await opened("anthropic/claude-opus-9"), await opened(""), await makeToken({ ...holder, model: "gone/model" }), await makeToken(holder)]) {
    expect((await ran(token)).model).toBe(TERRA.id);
    expect(w.rows("aiCostEvents").at(-1).model).toBe(TERRA.id);
  }
  // The caller cannot name one itself.
  expect((await w.ask(haiku, { ...STEP, model: HAIKU.id })).status).toBe(400);

  // Picked and then followed by a newer one: that one. Withdrawn: the default, also for a token already out.
  const next = listing("anthropic/claude-opus-5.6", 1, { mandatory: true, efforts: ["high", "low"] });
  await registry(w, [OPUS, TERRA, next]);
  expect((await ran(await opened(OPUS.id))).model).toBe(next.id);
  await registry(w, [TERRA, next]);
  expect((await ran(await opened(OPUS.id))).model).toBe(TERRA.id);
  expect((await ran(opus)).model).toBe(TERRA.id);
});

test("a helper that stops listening still pays for what was made", async () => {
  const w = world();
  let go;
  provider(stream([said("press #4"), new Promise((r) => (go = r)), "data: [DONE]\n\n"]));
  const reader = (await w.ask(await w.token())).body.getReader();
  await reader.read();
  await reader.cancel();
  go(event({ usage: USAGE }));
  await new Promise((r) => setTimeout(r, 20));
  expect(w.rows("aiCostEvents")[0]).toMatchObject({ status: "completed", costMicros: 550 });
});

test("a wrong, changed or old token opens nothing, and the provider is never asked", async () => {
  const w = world(), calls = provider(whole()), token = await w.token(), [payload, signature] = token.split(".");
  const forged = btoa(JSON.stringify({ organizationId: w.other._id, userId: w.stranger._id, expiresAt: Date.now() + 1e9 })).replace(/=+$/, "");
  for (const bad of ["", "nonsense", payload, `${forged}.${signature}`, `${payload}.${signature.slice(0, -4)}AAAA`]) expect(await refusal(await w.ask(bad))).toEqual([401, "invalid_api_key"]);
  process.env.FLUE_AGENT_SECRET = "another";
  expect((await w.ask(token)).status).toBe(401);
  process.env.FLUE_AGENT_SECRET = "glue";
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  expect((await w.ask(token)).status).toBe(401);
  expect(calls).toHaveLength(0);
  expect(w.rows("aiCostEvents")).toHaveLength(0);
});

test("a good token ends with the membership or a suspension, and never reaches another organization", async () => {
  const w = world(), calls = provider(whole()), token = await w.token();
  const crossed = await makeToken({ organizationId: w.other._id, userId: w.user._id, expiresAt: Date.now() + 1e6 });
  expect(await refusal(await w.ask(crossed))).toEqual([401, "invalid_api_key"]);
  w.rows("users").forEach((u) => (u.suspendedAt = 1));
  expect(await refusal(await w.ask(token))).toEqual([402, "insufficient_quota"]);
  w.rows("memberships")[0].status = "removed";
  expect((await w.ask(token)).status).toBe(401);
  expect(calls).toHaveLength(0);
  expect(w.rows("aiCostEvents")).toHaveLength(0);
});

test("another model, a picture on the web, tools and other shapes are not handed on", async () => {
  const w = world(), calls = provider(whole()), token = await w.token(), user = (content) => ({ ...STEP, messages: [{ role: "user", content }] });
  const bad = ["not json", "null", { ...STEP, model: "anthropic/claude-opus-5" }, { ...STEP, model: "toString" }, { ...STEP, messages: [] }, user([{ type: "image_url", image_url: { url: "https://a.test/x.png" } }]), user([null]), user(5), { ...STEP, messages: [{ role: "tool", content: "x" }] }];
  for (const body of bad) expect((await refusal(await w.ask(token, body)))[0]).toBe(400);
  expect(calls).toHaveLength(0);
  await (await w.ask(token, { ...STEP, tools: [{}], models: ["x"], plugins: [{ id: "web" }] })).text();
  expect(Object.keys(calls[0].body).sort()).toEqual(["max_tokens", "messages", "model", "reasoning", "stream", "usage"]);
});

test("trouble at the provider is told in our own words and costs nothing", async () => {
  const w = world(), token = await w.token(), answers = [
    [() => new Response("secret detail", { status: 429, headers: { "retry-after": "2" } }), 429],
    [() => new Response("secret detail", { status: 402 }), 502],
    [() => { throw new Error("secret detail"); }, 502],
  ];
  for (const [answer, status] of answers) {
    provider(answer);
    const res = await w.ask(token);
    expect(res.status).toBe(status);
    if (status === 429) expect(res.headers.get("retry-after")).toBe("2");
    expect(await res.text()).not.toContain("secret");
  }
  provider(stream([said("pre"), event({ error: { message: "secret detail" } })]));
  const text = await (await w.ask(token)).text();
  expect(text).toContain('"error"');
  expect(text).not.toContain("secret");
  expect(w.rows("aiCostEvents").map((r) => r.status)).toEqual(Array(4).fill("failed"));
  expect(w.rows("userCreditUsage")).toEqual([]);
});

test("a builder on a Mac has a token of its own: tools go along, pictures only to a model that sees, billed as the builder", async () => {
  const w = world(), picked = "z-ai/glm-5.3-flash", tool = { type: "function", function: { name: "look", description: "See it", parameters: { type: "object" } } };
  const got = await w.call(openBuilder, { organizationId: w.org._id, model: picked, task: "A list" }, "ann");
  expect(got).toMatchObject({ name: "mates/mac-builder", runs: picked });
  await expect(w.call(openBuilder, { organizationId: w.org._id, model: "nobody/nothing", task: "" }, "ann")).rejects.toThrow(/not enabled/);
  await expect(w.call(openBuilder, { organizationId: w.other._id, model: picked, task: "" }, "ann")).rejects.toThrow("You cannot use this organization");
  const calls = provider(whole()), call = { id: "c1", type: "function", function: { name: "look", arguments: "{}" } };
  const messages = [{ role: "system", content: "Rules" }, { role: "user", content: "Look" }, { role: "assistant", content: "", tool_calls: [{ ...call, extra: 1 }] }, { role: "tool", tool_call_id: "c1", content: "Seen" },
    { role: "user", content: [{ type: "text", text: "Pictures:" }, { type: "image_url", image_url: { url: PICTURE } }] }];
  await (await w.ask(got.token, { model: got.name, stream: true, tools: [tool], messages })).text();
  expect(calls[0].body).toMatchObject({ model: picked, tools: [tool], messages: [messages[0], messages[1], { role: "assistant", tool_calls: [call] }, messages[3], { role: "user" }] });
  expect(JSON.stringify(calls[0].body)).not.toContain("base64");
  expect(calls[0].body.messages[2].tool_calls[0]).not.toHaveProperty("extra");
  expect(w.rows("aiCostEvents")).toMatchObject([{ siteKey: "apps.builder", costCategory: "Apps", model: picked, userId: w.user._id, costMicros: 550, status: "completed" }]);
  // Neither token opens the other side.
  expect((await w.ask(got.token)).status).toBe(400);
  expect((await w.ask(await w.token(), { model: got.name, messages })).status).toBe(400);
});
