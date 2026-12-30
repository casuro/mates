import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { createHmac } from "node:crypto";
import { callbackUrlOf, signedHeaders, signingKeyOf, verifyCallback } from "../apps/web/convex/lib/mcpEvents.ts";
import * as dots from "../apps/web/convex/mates/dots.ts";
import { deleteByClerkId } from "../apps/web/convex/core/users/deletion.ts";
import { postTaskFor, removeAgentFor } from "../apps/web/convex/mates/outsideAgents.ts";
import { check, ring, sendQuietly } from "../apps/web/convex/mates/outsideRing.ts";
import { connect, list, newToken, setEnabled } from "../apps/web/convex/mates/outsideSettings.ts";
import { backend } from "./events-reads-db.mjs";

// OpenAI's dots as an outside agent (convex/mates/dots.ts): ChatGPT acts as
// the signed-in person, watches with a verified callback and is called there
// when a task waits. The fetch in place of the real one answers as ChatGPT
// does; nothing leaves this machine.

const SECRET = "glue";
const ACME = "organizations:acme";
const BETA = "organizations:beta";
const KEY = Buffer.alloc(32, 9);
const WHSEC = `whsec_${KEY.toString("base64")}`;
const URL_ = "https://chatgpt.example.com/mcp/callback_1";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const saved = {};
const realFetch = globalThis.fetch;
beforeAll(() => {
  for (const key of ["FLUE_AGENT_SECRET", "AI_KEY_ENC_SECRET", ...Object.keys(process.env).filter((k) => k.startsWith("VAULT_"))]) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.FLUE_AGENT_SECRET = SECRET;
  process.env.AI_KEY_ENC_SECRET = Buffer.alloc(32, 7).toString("base64");
});
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
afterEach(() => {
  setSystemTime();
  globalThis.fetch = realFetch;
});

const sign = (key, { headers, body }) => `v1,${createHmac("sha256", key).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64")}`;

function world() {
  const people = ["pat", "sam"];
  const b = backend({
    organizations: [ACME, BETA].map((_id) => ({ _id, name: _id, plan: "enterprise", memberCount: 2 })),
    users: people.map((id) => ({ _id: `users:${id}`, clerkId: `clerk-${id}`, email: `${id}@x.test` })),
    memberships: people.flatMap((id) => [ACME, BETA].map((orgId) => ({ _id: `memberships:${id}-${orgId}`, orgId, userId: `users:${id}`, role: "owner", status: "active" }))),
    mates: people.flatMap((id) => [ACME, BETA].map((organizationId) => ({ _id: `mates:${id}-${organizationId}`, organizationId, ownerId: `users:${id}`, name: "Nora", instructions: "" }))),
  });
  const as = (who) => ({ ...b.execution(), auth: { getUserIdentity: async () => ({ subject: `clerk-${who}` }) } });
  const signedIn = (fn, args, who = "pat") => fn._handler(as(who), args);
  const call = (fn, args = {}, who = "pat") => fn._handler(b.execution(), { secret: SECRET, clerkUserId: `clerk-${who}`, ...args });
  const add = async (who = "pat", organizationId = ACME) => (await signedIn(connect, { organizationId, kind: "dots", name: "Dots" }, who)).agentId;

  // ChatGPT: echoes a challenge, and takes an event with `answer`.
  const calls = [];
  const chatgpt = { challenge: (body) => Response.json({ challenge: body.challenge }), answer: () => new Response(null, { status: 202 }) };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, ...init, json: body });
    return body.type === "verification" ? chatgpt.challenge(body) : chatgpt.answer(url, calls.length);
  };
  const events = () => calls.filter((c) => c.json.eventId);
  const subscribe = (over = {}, who = "pat") => dots.subscribe._handler(b.action, { secret: SECRET, clerkUserId: `clerk-${who}`, url: URL_, signingSecret: WHSEC, ...over });
  const post = async (agentId, brief = "Find 42", who = "pat", org = ACME) => (await postTaskFor(b.execution(), { mateId: `mates:${who}-${org}`, agentId, brief, idempotencyKey: brief })).taskId;
  const task = (id) => b.tables.mateOutsideTasks.find((t) => t._id === id);
  const subs = () => b.tables.mateDotSubscriptions ?? [];
  const rings = () => b.scheduled.filter((job) => job.name === "mates/outsideRing:ring").map((job) => job.args);
  const doRing = (args) => ring._handler(b.action, args);
  const live = async (organizationId = ACME) => (await signedIn(list, { organizationId })).find((a) => a.kind === "dots")?.watching;
  return { b, signedIn, call, add, calls, chatgpt, events, subscribe, post, task, subs, rings, doRing, live };
}

test("connecting Dots gives no code, once per organization, and it has none to replace", async () => {
  const w = world();
  const made = await w.signedIn(connect, { organizationId: ACME, kind: "dots", name: "Dots" });
  expect(Object.keys(made)).toEqual(["agentId"]);
  expect(w.b.tables.mateOutsideAgents[0]).not.toHaveProperty("tokenHash");
  await expect(w.signedIn(connect, { organizationId: ACME, kind: "dots", name: "Another" })).rejects.toThrow("already connected Dots");
  await expect(w.signedIn(newToken, { agentId: made.agentId })).rejects.toThrow("has no code");
  expect(w.b.tables.mateOutsideAgents[0]).not.toHaveProperty("tokenHash");
  await w.add("pat", BETA);
  await w.add("sam");
  expect((await w.signedIn(connect, { organizationId: ACME, kind: "muse", name: "Muse" })).token).toStartWith("coa_");
});

test("the wrong secret, a stranger, and someone without Dots on get nothing", async () => {
  const w = world();
  expect(await w.call(dots.checkPerson, { clientId: "chatgpt" })).toEqual({ ok: false, reason: "not_connected" });
  expect(await w.call(dots.checkPerson, { clientId: "chatgpt" }, "nobody")).toEqual({ ok: false, reason: "not_connected" });
  expect(await w.subscribe()).toEqual({ ok: false, reason: "not_connected" });
  const agentId = await w.add();
  expect(await w.call(dots.checkPerson, { clientId: "chatgpt" })).toEqual({ ok: true });
  expect(w.b.tables.mateOutsideAgents[0].lastSeenAt).toBeNumber();
  await w.signedIn(setEnabled, { agentId, enabled: false });
  expect(await w.call(dots.checkPerson, { clientId: "chatgpt" })).toEqual({ ok: false, reason: "switched_off" });
  expect(await w.call(dots.readTask)).toEqual({ ok: false, reason: "switched_off" });
  expect(await w.subscribe()).toEqual({ ok: false, reason: "switched_off" });
  await expect(w.subscribe({ secret: "guess" })).rejects.toThrow("Invalid server secret");
  for (const fn of [dots.checkPerson, dots.readTask, dots.claimTask, dots.finishTask, dots.unsubscribe, dots.isTaskClient]) {
    await expect(w.call(fn, { secret: "guess", taskId: "x", url: URL_, clientId: "x" })).rejects.toThrow("Invalid server secret");
  }
  expect(w.calls).toEqual([]);
});

test("one sign-in serves both organizations, oldest first, and stops where the person left", async () => {
  const w = world();
  const [acme, beta] = [await w.add(), await w.add("pat", BETA)];
  const now = Date.now();
  setSystemTime(now);
  const first = await w.post(beta, "In Beta", "pat", BETA);
  setSystemTime(now + 1000);
  const second = await w.post(acme, "In Acme");
  expect((await w.call(dots.readTask)).task).toMatchObject({ taskId: first, brief: "In Beta" });
  const { claimId } = await w.call(dots.claimTask, { taskId: first });
  expect((await w.call(dots.readTask)).task.taskId).toBe(second);
  expect(await w.call(dots.claimTask, { taskId: first })).toEqual({ ok: false, reason: "taken" });
  const done = { taskId: first, claimId, outcome: "completed", result: "42" };
  expect(await w.call(dots.finishTask, { ...done, claimId: "other" })).toEqual({ ok: false, reason: "wrong_claim" });
  for (let i = 0; i < 2; i++) expect(await w.call(dots.finishTask, done)).toEqual({ ok: true, state: "completed" });
  expect(w.b.tables.mateWakeDeliveries).toHaveLength(1);
  w.b.tables.memberships.find((m) => m._id === `memberships:pat-${ACME}`).status = "removed";
  expect(await w.call(dots.readTask, { taskId: second })).toEqual({ ok: false, reason: "not_found" });
});

test("someone else's task, or one given to another of the person's agents, is not found", async () => {
  const w = world();
  await w.add();
  const sams = await w.add("sam");
  const muse = (await w.signedIn(connect, { organizationId: ACME, kind: "muse", name: "Muse" })).agentId;
  for (const taskId of [await w.post(sams, "Sam's", "sam"), await w.post(muse, "For Muse"), "nonsense"]) {
    expect(await w.call(dots.readTask, { taskId })).toEqual({ ok: false, reason: "not_found" });
    expect(await w.call(dots.claimTask, { taskId })).toEqual({ ok: false, reason: "not_found" });
    expect(await w.call(dots.finishTask, { taskId, claimId: "x", outcome: "completed", result: "y" })).toEqual({ ok: false, reason: "not_found" });
  }
  expect(await w.call(dots.readTask)).toEqual({ ok: true, task: null });
});

test("a signature is Standard Webhooks, byte for byte", async () => {
  // The example of the Standard Webhooks spec's own libraries.
  const headers = await signedHeaders("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", '{"test": 2432232314}', 1614265330_999);
  expect(headers).toEqual({
    "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
    "webhook-timestamp": "1614265330",
    "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  });
  for (const [bytes, ok] of [[23, false], [24, true], [64, true], [65, false]]) expect(signingKeyOf(`whsec_${Buffer.alloc(bytes, 1).toString("base64")}`) !== null).toBe(ok);
  for (const bad of [KEY.toString("base64"), "whsec_", "whsec_***not base64***"]) expect(signingKeyOf(bad)).toBeNull();
});

test("only a public https address is called back", () => {
  for (const bad of [
    "http://a.example.com/x", "https://a.example.com:8443/x", "https://me:pw@a.example.com/x", "https://127.0.0.1/x", "https://2130706433/x", "https://0x7f.1/x",
    "https://[::1]/x", "https://169.254.169.254/latest", "https://localhost/x", "https://a.localhost/x", "https://db.internal/x", "https://printer.local/x",
    "https://localhost./x", "https://intranet/x", "not a url", "", `https://a.example.com/${"x".repeat(3000)}`,
  ]) expect([bad.slice(0, 60), callbackUrlOf(bad)]).toEqual([bad.slice(0, 60), null]);
  expect(callbackUrlOf("https://A.example.com:443/x?y=1#z")).toBe("https://a.example.com/x?y=1");
});

test("a subscription is kept only once its callback answers the signed challenge", async () => {
  const w = world();
  await w.add();
  expect(await w.live()).toBe(false);
  const got = await w.subscribe();
  expect(got.id).toMatch(/^sub_[0-9a-f]{64}$/);
  const [asked] = w.calls;
  expect(asked).toMatchObject({ url: URL_, method: "POST", redirect: "manual", json: { type: "verification", challenge: expect.any(String) } });
  expect(asked.headers["webhook-id"]).toStartWith("msg_verification_");
  expect(asked.headers["X-MCP-Subscription-Id"]).toBe(got.id);
  expect(asked.headers["webhook-signature"]).toBe(sign(KEY, asked));
  expect(await w.live()).toBe(true);
  expect(JSON.stringify(w.subs())).not.toContain(KEY.toString("base64"));

  const late = () => { throw new DOMException("late", "TimeoutError"); };
  const answers = {
    challenge_failed: [() => Response.json({ challenge: "other" }), () => Response.json({}), () => new Response("ok"), () => Response.json(null), (b) => Response.json({ challenge: b.challenge }, { status: 500 }), (b) => Response.json({ challenge: b.challenge, more: "x".repeat(50_000) }), () => new Response(null, { status: 307, headers: { Location: "https://evil.test" } }), () => { throw new Error("refused"); }],
    timeout: [late],
  };
  for (const [reason, all] of Object.entries(answers)) {
    for (const challenge of all) {
      w.chatgpt.challenge = challenge;
      expect(await w.subscribe({ url: "https://chatgpt.example.com/other" })).toEqual({ ok: false, reason });
    }
  }
  expect(w.subs()).toHaveLength(1);
  const before = w.calls.length;
  expect(await w.subscribe({ url: "https://10.0.0.1/x" })).toEqual({ ok: false, reason: "bad_url" });
  expect(await w.subscribe({ signingSecret: "whsec_c2hvcnQ=" })).toEqual({ ok: false, reason: "bad_secret" });
  expect(w.calls).toHaveLength(before);
});

test("asked again it is the same one with the new secret and lifetime; it ends when it said", async () => {
  const w = world();
  const agentId = await w.add();
  const now = Date.UTC(2026, 11, 26);
  setSystemTime(now);
  const ends = async (ttlMs) => (await w.subscribe(ttlMs === undefined ? {} : { ttlMs })).refreshBefore;
  expect(await ends()).toBe(new Date(now + 7 * DAY).toISOString());
  expect(await ends(90 * DAY)).toBe(new Date(now + 30 * DAY).toISOString());
  expect(await ends(1)).toBe(new Date(now + 60 * MINUTE).toISOString());
  expect(await ends(null)).toBeNull();
  expect(w.subs()).toHaveLength(1);
  expect(w.subs()[0]).not.toHaveProperty("expiresAt");
  const other = Buffer.alloc(24, 5);
  await w.subscribe({ signingSecret: `whsec_${other.toString("base64")}`, ttlMs: 2 * 60 * MINUTE });
  expect(w.subs()).toHaveLength(1);
  const taskId = await w.post(agentId);
  await w.doRing({ taskId, attempt: 1, round: 1 });
  expect(w.events()[0].headers["webhook-signature"]).toBe(sign(other, w.events()[0]));

  setSystemTime(now + 2 * 60 * MINUTE);
  expect(await w.live()).toBe(false);
  await w.doRing({ taskId, attempt: 1, round: 2 });
  expect(w.events()).toHaveLength(1);
  // The expired one goes at the next subscribe, and the task that waits is rung.
  expect(w.rings()).toEqual([]);
  await w.subscribe({ url: "https://chatgpt.example.com/new" });
  expect(w.subs().map((s) => s.url)).toEqual(["https://chatgpt.example.com/new"]);
  expect(w.rings()).toEqual([{ taskId, attempt: 1, round: now + 2 * 60 * MINUTE }]);
});

test("ten at most for a person, the one longest without a success gives way, a refresh not counted, and unsubscribe takes one away", async () => {
  const w = world();
  await w.add();
  await w.add("sam");
  const url = (i) => `https://chatgpt.example.com/${i}`;
  const now = Date.UTC(2026, 11, 26);
  for (let i = 0; i < 10; i++) {
    setSystemTime(now + i);
    expect((await w.subscribe({ url: url(i) })).ok).toBe(true);
  }
  setSystemTime(now + 10);
  expect((await w.subscribe({ url: url(0) })).ok).toBe(true);
  expect(w.subs()).toHaveLength(10);
  // One that fails its challenge takes nobody's place.
  const { challenge } = w.chatgpt;
  w.chatgpt.challenge = () => new Response(null, { status: 404 });
  expect(await w.subscribe({ url: url(10) })).toEqual({ ok: false, reason: "challenge_failed" });
  expect(w.subs()).toHaveLength(10);
  w.chatgpt.challenge = challenge;
  expect((await w.subscribe({ url: url(10) })).ok).toBe(true);
  expect(w.subs().map((s) => s.url).sort()).toEqual([0, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(url).sort());
  expect((await w.subscribe({ url: url(3) }, "sam")).ok).toBe(true);
  for (const gone of [url(3), url(3), "nonsense"]) expect(await w.call(dots.unsubscribe, { url: gone })).toEqual({ ok: true });
  expect(await w.call(dots.unsubscribe, { url: url(4) }, "nobody")).toEqual({ ok: true });
  expect(w.subs()).toHaveLength(10);
  expect(w.subs().filter((s) => s.ownerId === "users:sam")).toHaveLength(1);
  expect((await w.subscribe({ url: url(11) })).ok).toBe(true);
  expect(w.subs()).toHaveLength(11);
});

test("a ring is the signed event with the task's id alone; a retry keeps its id, ringing again has a new one", async () => {
  const w = world();
  const agentId = await w.add();
  const { id } = await w.subscribe();
  const now = Date.UTC(2026, 11, 26);
  setSystemTime(now);
  await sendQuietly(w.b.execution(), { agent: w.b.tables.mateOutsideAgents[0], brief: "A private brief", idempotencyKey: "k" });
  expect(agentId).toBe(w.b.tables.mateOutsideAgents[0]._id);
  const [{ taskId }] = w.rings();
  expect(w.rings()).toEqual([{ taskId, attempt: 1, round: 1 }]);
  w.chatgpt.answer = () => new Response(null, { status: 503 });
  await w.doRing(w.rings()[0]);
  const [sent] = w.events();
  expect(sent.json).toEqual({ eventId: `task:${taskId}:1`, name: "task.waiting", timestamp: "2026-12-26T00:00:00.000Z", data: { task_id: taskId }, cursor: null });
  expect(sent.headers).toMatchObject({ "Content-Type": "application/json", "webhook-id": `task:${taskId}:1`, "webhook-timestamp": String(now / 1000), "X-MCP-Subscription-Id": id });
  expect(sent.headers["webhook-signature"]).toBe(sign(KEY, sent));
  expect(sent.redirect).toBe("manual");
  expect(sent.body).not.toContain("private");

  setSystemTime(now + 5000);
  w.chatgpt.answer = () => new Response(null, { status: 202 });
  expect(w.rings().at(-1)).toEqual({ taskId, attempt: 2, round: 1 });
  await w.doRing(w.rings().at(-1));
  expect(w.events()[1].headers["webhook-id"]).toBe(sent.headers["webhook-id"]);
  expect(w.events()[1].headers["webhook-timestamp"]).not.toBe(sent.headers["webhook-timestamp"]);
  expect(w.task(taskId)).toMatchObject({ ringStatus: "HTTP 202", ringAccepted: true, ringCount: 2 });

  await check._handler(w.b.execution(), { taskId, at: "ring_again" });
  await w.doRing(w.rings().at(-1));
  expect(w.events()[2].json.eventId).toBe(`task:${taskId}:2`);
  await w.call(dots.claimTask, { taskId });
  await w.doRing({ taskId, attempt: 1, round: 3 });
  expect(w.events()).toHaveLength(3);
});

test("every live address is told; one that takes it is enough, and 410 or 413 is not tried again", async () => {
  const w = world();
  const agentId = await w.add();
  const second = "https://chatgpt.example.com/2";
  await w.subscribe();
  await w.subscribe({ url: second });
  const taskId = await w.post(agentId);
  const ringing = async (one, two) => {
    const before = w.rings().length;
    w.chatgpt.answer = (url) => new Response(null, { status: url === second ? two : one });
    await w.doRing({ taskId, attempt: 1, round: 1 });
    return { accepted: w.task(taskId).ringAccepted, status: w.task(taskId).ringStatus, again: w.rings().length > before };
  };
  expect(await ringing(500, 200)).toEqual({ accepted: true, status: "HTTP 200", again: false });
  expect(w.events().map((e) => e.url).sort()).toEqual([second, URL_].sort());
  expect(await ringing(410, 503)).toEqual({ accepted: false, status: "HTTP 503", again: true });
  expect(await ringing(410, 413)).toEqual({ accepted: false, status: "HTTP 413", again: false });
  // The one that is gone is dropped at once, the other not yet.
  expect(w.subs().map((s) => s.url)).toEqual([second]);
});

test("watching from nowhere is said and not retried; a new subscription rings what waits, at most 20", async () => {
  const w = world();
  const [acme, beta] = [await w.add(), await w.add("pat", BETA)];
  const ids = [];
  for (let i = 0; i < 15; i++) ids.push(await w.post(acme, `A${i}`));
  for (let i = 0; i < 15; i++) ids.push(await w.post(beta, `B${i}`, "pat", BETA));
  await w.doRing({ taskId: ids[0], attempt: 1, round: 1 });
  expect(w.task(ids[0])).toMatchObject({ ringStatus: "it is not watching for tasks yet", ringAccepted: false });
  expect(w.rings()).toEqual([]);
  await w.call(dots.claimTask, { taskId: ids[1] });
  await w.subscribe();
  expect(w.rings()).toHaveLength(20);
  expect(new Set(w.rings().map((r) => r.taskId)).size).toBe(20);
  expect(w.rings().map((r) => r.taskId)).not.toContain(ids[1]);
  // A refresh rings nothing.
  await w.subscribe();
  expect(w.rings()).toHaveLength(20);
});

test("a task nobody took says what to do, and one taken has 60 minutes", async () => {
  const w = world();
  const agentId = await w.add();
  const never = await w.post(agentId, "Never");
  await w.doRing({ taskId: never, attempt: 1, round: 1 });
  await check._handler(w.b.execution(), { taskId: never, at: "unclaimed" });
  expect(w.task(never).reason).toBe("It did not pick up the task within 30 minutes. It could not be woken (it is not watching for tasks yet). Ask your dot to watch Mates for tasks.");
  await w.subscribe();
  const quiet = await w.post(agentId, "Quiet");
  await w.doRing({ taskId: quiet, attempt: 1, round: 1 });
  await check._handler(w.b.execution(), { taskId: quiet, at: "unclaimed" });
  expect(w.task(quiet).reason).toBe("It did not pick up the task within 30 minutes. Ask your dot to watch Mates for tasks.");
  const slow = await w.post(agentId, "Slow");
  await w.call(dots.claimTask, { taskId: slow });
  await check._handler(w.b.execution(), { taskId: slow, at: "unfinished" });
  expect(w.task(slow).reason).toBe("It took the task but did not finish within 60 minutes.");
});

test("subscriptions outlive the person's Dots, so connecting again just works, and go with their account", async () => {
  const w = world();
  const first = await w.add();
  await w.subscribe({ ttlMs: null });
  await removeAgentFor(w.b.execution(), first);
  const taskId = await w.post(await w.add());
  await w.doRing({ taskId, attempt: 1, round: 1 });
  expect([w.events().length, w.task(taskId).ringStatus, await w.live()]).toEqual([1, "HTTP 202", true]);
  await w.add("sam");
  await w.subscribe({}, "sam");
  await deleteByClerkId._handler(w.b.execution(), { clerkId: "clerk-sam" });
  expect(w.subs().map((s) => s.ownerId)).toEqual(["users:pat"]);
});

test("a live address is renewed without a second challenge; one that ended is challenged again", async () => {
  const w = world();
  await w.add();
  const now = Date.UTC(2026, 11, 26);
  setSystemTime(now);
  await w.subscribe({ ttlMs: 120 * MINUTE });
  // ChatGPT answers the one challenge it expects and no other.
  w.chatgpt.challenge = () => new Response(null, { status: 404 });
  setSystemTime(now + 60 * MINUTE);
  expect(await w.subscribe({ ttlMs: 120 * MINUTE })).toMatchObject({ ok: true, refreshBefore: new Date(now + 180 * MINUTE).toISOString() });
  expect(w.calls).toHaveLength(1);
  setSystemTime(now + 120 * MINUTE + 1);
  expect(await w.live()).toBe(true);
  setSystemTime(now + 180 * MINUTE);
  expect(await w.subscribe()).toEqual({ ok: false, reason: "challenge_failed" });
  expect(w.calls).toHaveLength(2);
});

test("a callback that only refuses is dropped after a day; a success, a renewal or an outage starts no count", async () => {
  const w = world();
  const agentId = await w.add();
  const now = Date.UTC(2026, 11, 26);
  setSystemTime(now);
  await w.subscribe({ ttlMs: null });
  const taskId = await w.post(agentId);
  let round = 0;
  const answers = async (status, at) => {
    setSystemTime(now + at);
    w.chatgpt.answer = () => new Response(null, { status });
    await w.doRing({ taskId, attempt: 1, round: ++round });
    return w.subs().length;
  };
  expect(await answers(503, 0)).toBe(1);
  expect(await answers(503, 2 * DAY)).toBe(1);
  expect(await answers(403, 2 * DAY)).toBe(1);
  expect(await answers(202, 3 * DAY - 1)).toBe(1);
  expect(await answers(403, 4 * DAY)).toBe(1);
  expect((await w.subscribe({ ttlMs: null })).ok).toBe(true);
  expect(await answers(403, 6 * DAY)).toBe(1);
  expect(await answers(403, 7 * DAY - 1)).toBe(1);
  expect(await answers(403, 7 * DAY)).toBe(0);
});

test("Dots turned on again is told of the tasks that waited", async () => {
  const w = world();
  const agentId = await w.add();
  await w.subscribe();
  const taskId = await w.post(agentId);
  await w.signedIn(setEnabled, { agentId, enabled: false });
  await w.doRing({ taskId, attempt: 1, round: 1 });
  expect(w.events()).toEqual([]);
  await w.signedIn(setEnabled, { agentId, enabled: true });
  await w.signedIn(setEnabled, { agentId, enabled: true });
  expect(w.rings().map((r) => r.taskId)).toEqual([taskId]);
  await w.doRing(w.rings()[0]);
  expect(w.task(taskId).ringAccepted).toBe(true);
});

test("the task of an organization the person left is not sent to their ChatGPT", async () => {
  const w = world();
  const beta = await w.add("pat", BETA);
  await w.add();
  await w.subscribe();
  const taskId = await w.post(beta, "Beta's task", "pat", BETA);
  w.b.tables.memberships.find((m) => m.userId === "users:pat" && m.orgId === BETA).status = "removed";
  await w.doRing({ taskId, attempt: 1, round: 1 });
  expect(w.events()).toEqual([]);
});

test("an event tried again is signed with the secret the callback holds by then", async () => {
  const w = world();
  const agentId = await w.add();
  await w.subscribe();
  const taskId = await w.post(agentId);
  w.chatgpt.answer = () => new Response(null, { status: 503 });
  await w.doRing({ taskId, attempt: 1, round: 1 });
  const other = Buffer.alloc(24, 5);
  await w.subscribe({ signingSecret: `whsec_${other.toString("base64")}` });
  await w.doRing({ taskId, attempt: 2, round: 1 });
  expect(w.events().at(-1).headers["webhook-signature"]).toBe(sign(other, w.events().at(-1)));
});

test("finished a second time in other words, it is refused and nothing changes", async () => {
  const w = world();
  const agentId = await w.add();
  const taskId = await w.post(agentId);
  const { claimId } = await w.call(dots.claimTask, { taskId });
  expect(await w.call(dots.claimTask, { taskId })).toEqual({ ok: false, reason: "taken" });
  await w.call(dots.finishTask, { taskId, claimId, outcome: "completed", result: "42" });
  expect(await w.call(dots.finishTask, { taskId, claimId, outcome: "failed", result: "43" })).toEqual({ ok: false, reason: "closed" });
  expect(w.task(taskId)).toMatchObject({ state: "completed", result: "42" });
  await w.signedIn(setEnabled, { agentId, enabled: false });
  expect(await w.call(dots.finishTask, { taskId, claimId, outcome: "completed", result: "42" })).toEqual({ ok: false, reason: "switched_off" });
});

test("a callback that is late says timeout, however the call was cut off and however far it got", async () => {
  const callback = { subscriptionId: "sub_1", url: URL_, secret: WHSEC };
  const cut = (_, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const deaf = () => new Promise(() => {});
  const slowBody = async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("{")) }));
  for (const fetcher of [cut, deaf, slowBody]) expect(await verifyCallback(callback, fetcher, 20)).toBe("timeout");
});

test("an OAuth client belongs to the door it signed in at first", async () => {
  const w = world();
  const isTaskClient = (clientId) => w.call(dots.isTaskClient, { clientId });
  // Marked with no Dots connected as well: it signed in at this door.
  expect(await w.call(dots.checkPerson, { clientId: "chatgpt" })).toEqual({ ok: false, reason: "not_connected" });
  await w.add();
  expect(await isTaskClient("chatgpt")).toBe(true);
  for (let i = 0; i < 2; i++) expect(await isTaskClient("claude-code")).toBe(false);
  for (const clientId of ["claude-code", ""]) expect(await w.call(dots.checkPerson, { clientId })).toEqual({ ok: false, reason: "wrong_door" });
  expect(w.b.tables.mateOutsideAgents[0]).not.toHaveProperty("lastSeenAt");
  expect(await w.call(dots.checkPerson, { clientId: "chatgpt" })).toEqual({ ok: true });
  expect(await isTaskClient("")).toBe(false);
  expect(w.b.tables.mateMcpClients.map((c) => [c.clientId, c.door])).toEqual([["chatgpt", "tasks"], ["claude-code", "mates"]]);
});
