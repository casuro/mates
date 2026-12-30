import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { decide, expire, pendingForOwner } from "../apps/web/convex/mates/approvals.ts";
import { claimTask, connectAgentFor, finishTask, job, jobTexts, readTask } from "../apps/web/convex/mates/outsideAgents.ts";
import * as ringing from "../apps/web/convex/mates/outsideRing.ts";
import { wakeUrlOf } from "../apps/web/convex/lib/outsideKinds.ts";
import { encryptSecret } from "../apps/web/convex/lib/keycrypto.ts";
import { sha256Hex } from "../apps/web/convex/microApps/access.ts";
import { outsideCardPlaces } from "../apps/web/src/lib/mate-chat/outside-cards.ts";
import { openerTools } from "../apps/agents/flue/src/mate-channel.ts";
import { ORG, SECRET, withTestEnv, world } from "./mate-channel-world.mjs";

// Handing a task to an outside agent (convex/mates/outsideRing.ts): the
// owner approves the whole brief, the webhook is rung with the task's id
// alone, and the timers watch for the claim. The webhook is a stand-in on
// 127.0.0.1: the code only ever asks for the allowed address, and the fetch
// put in its place sends that there. Nothing leaves this machine.

withTestEnv();

const HOOK = "https://api2.cursor.sh/automations/webhook/routine-1";
const KEY = "crsr_stand-in";
const BRIEF = "Find three venues in Denver for 40 people.\nBudget: 5000 dollars.";
const MINUTE = 60_000;

let server;
let hits;
let answers;
const realFetch = globalThis.fetch;
const toStandIn = (url, init) => {
  if (new URL(url).hostname !== "api2.cursor.sh") throw new Error(`asked for ${url}`);
  return realFetch(`http://127.0.0.1:${server.port}${new URL(url).pathname}`, init);
};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      hits.push({ path: new URL(request.url).pathname, method: request.method, auth: request.headers.get("authorization"), body: await request.text() });
      return answers.shift()?.() ?? new Response("ok");
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  hits = [];
  answers = [];
  globalThis.fetch = toStandIn;
});
afterEach(() => setSystemTime());

async function setup({ kind = "grok_bot", url = HOOK } = {}) {
  const w = await world();
  // The shared world knows no outside task ids, which claims arrive as.
  const base = w.ctx;
  const delays = {};
  w.ctx = (who) => {
    const ctx = base(who);
    const { scheduler } = ctx;
    const runAfter = async (delay, fn, args) => {
      if (args.at) delays[args.at] = delay;
      return await scheduler.runAfter(delay, fn, args);
    };
    return { ...ctx, scheduler: { ...scheduler, runAfter }, db: { ...ctx.db, normalizeId: (table, id) => (["mateOutsideTasks", "mateApprovalRequests"].includes(table) ? (id.startsWith(`${table}:`) ? id : null) : ctx.db.normalizeId(table, id)) } };
  };
  const { agentId, token } = await connectAgentFor(w.ctx(null), { organizationId: ORG, ownerId: "user_noor", kind, name: "Grok" });
  if (url) await w.ctx(null).db.patch(agentId, { webhookUrl: url, webhookKeySealed: await encryptSecret(KEY) });
  const caller = { secret: SECRET, tokenHash: await sha256Hex(token) };
  const tasks = () => w.b.tables.mateOutsideTasks ?? [];
  const wakes = () => (w.b.tables.mateWakeDeliveries ?? []).map((row) => row.signal);
  const ask = (over = {}) => ringing.askForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", agent: "grok", task: BRIEF, ...over });
  const answer = (approvalId, decision, who = "noor") => decide._handler(w.ctx(who), { approvalId, decision });
  // The rings the scheduler holds, and the action run against the real mutations.
  const pendingRings = () => w.scheduled("mates/outsideRing:ring");
  const action = {
    runMutation: async (ref, args) => {
      const name = Object.keys(ringing).find((n) => String(ref[Symbol.for("functionName")]).endsWith(`:${n}`));
      return await ringing[name]._handler(w.ctx(null), args);
    },
  };
  const ring = (attempt = 1) => ringing.ring._handler(action, { taskId: tasks()[0]._id, attempt, round: 1 });
  const check = (at) => ringing.check._handler(w.ctx(null), { taskId: tasks()[0]._id, at });
  const claim = (taskId = tasks()[0]._id) => claimTask._handler(w.ctx(null), { ...caller, taskId });
  const next = async () => (await readTask._handler(w.ctx(null), caller)).task;
  const finish = (claimId, taskId = tasks()[0]._id) => finishTask._handler(w.ctx(null), { ...caller, taskId, claimId, outcome: "completed", result: "Three venues" });
  const sent = async () => {
    const asked = await ask();
    await answer(asked.approvalId, "approved");
  };
  return { w, delays, agentId, tasks, wakes, ask, answer, pendingRings, ring, check, claim, next, finish, sent };
}

test("asking sends nothing: the owner sees the agent and the whole brief, once", async () => {
  const s = await setup();
  const long = `${BRIEF}\n${"x".repeat(7000)}`;
  const asked = await s.ask({ task: long });
  expect(asked).toMatchObject({ ok: true, agent: "Grok" });
  expect((await s.ask({ task: long })).approvalId).toBe(asked.approvalId);
  const pending = await pendingForOwner._handler(s.w.ctx("noor"), { organizationId: ORG });
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ outsideAgent: "Grok", outsideAgentKind: "grok_bot", detail: long, mateName: "Nora", channelId: null });
  expect(await pendingForOwner._handler(s.w.ctx("john"), { organizationId: ORG })).toEqual([]);
  expect(s.tasks()).toEqual([]);
  expect(s.pendingRings()).toEqual([]);
  expect(hits).toEqual([]);
});

test("only the owner's own agents that are on can be asked", async () => {
  const s = await setup();
  expect((await s.ask({ mateId: "mate_jules" })).ok).toBe(false);
  expect((await s.ask({ agent: "Muse" })).reason).toContain("Connected: Grok");
  expect((await s.ask({ task: "x".repeat(8001) })).ok).toBe(false);
  await s.w.ctx(null).db.patch(s.agentId, { enabled: false });
  expect((await s.ask()).ok).toBe(false);
  await expect(s.ask({ secret: "wrong" })).rejects.toThrow();
});

test("declined or expired, nothing is sent and the mate is told once", async () => {
  for (const outcome of ["denied", "expired"]) {
    const s = await setup();
    const { approvalId } = await s.ask();
    await expect(s.answer(approvalId, "approved", "john")).rejects.toThrow();
    if (outcome === "denied") await s.answer(approvalId, "denied");
    else await expire._handler(s.w.ctx(null), { approvalId });
    await expect(s.answer(approvalId, "approved")).rejects.toThrow();
    expect(s.tasks()).toEqual([]);
    expect(s.pendingRings()).toEqual([]);
    expect(hits).toEqual([]);
    expect(s.wakes()).toHaveLength(1);
    expect(s.wakes()[0]).toMatchObject({ type: "outside_task.update", attributes: { from: "casuro", agentName: "Grok" } });
    expect(s.wakes()[0].body).toContain("nothing was sent");
  }
});

test("an agent turned off before the yes gets nothing", async () => {
  const s = await setup();
  const { approvalId } = await s.ask();
  await s.w.ctx(null).db.patch(s.agentId, { enabled: false });
  await expect(s.answer(approvalId, "approved")).rejects.toThrow("turned off or removed");
  expect(s.tasks()).toEqual([]);
});

test("a mate may have five tasks waiting on its owner", async () => {
  const s = await setup();
  for (let i = 0; i < 5; i++) expect((await s.ask({ task: `task ${i}` })).ok).toBe(true);
  expect((await s.ask({ task: "one more" })).reason).toContain("already wait");
  expect((await s.ask({ task: "task 0" })).ok).toBe(true);
});

test("a key the agent refuses is said when the task fails", async () => {
  const s = await setup();
  await s.sent();
  answers = [() => new Response("", { status: 401 })];
  await s.ring();
  await s.check("unclaimed");
  expect(s.wakes()[0].body).toContain("could not be woken (HTTP 401): remove it in Settings > Agents and connect it again.");
});

test("approved, the exact brief is posted and the ring carries the task's id and the key, never the brief", async () => {
  const s = await setup();
  await s.sent();
  const [task] = s.tasks();
  expect(task).toMatchObject({ state: "submitted", brief: BRIEF, mateId: "mate_nora" });
  expect(s.pendingRings()).toHaveLength(1);
  await s.ring();
  expect(hits).toEqual([{ path: "/automations/webhook/routine-1", method: "POST", auth: `Bearer ${KEY}`, body: JSON.stringify({ task_id: task._id }) }]);
  expect(s.tasks()[0]).toMatchObject({ ringCount: 1, ringStatus: "HTTP 200" });
  expect(s.pendingRings()).toHaveLength(1);
});

test("a ring that fails for now is tried again twice; one refused is not", async () => {
  const s = await setup();
  await s.sent();
  answers = [() => new Response("secret detail", { status: 503 }), () => new Response("", { status: 429 }), () => new Response("", { status: 500 })];
  await s.ring(1);
  expect(s.tasks()[0].ringStatus).toBe("HTTP 503");
  expect(s.pendingRings().at(-1).args.attempt).toBe(2);
  await s.ring(2);
  expect(s.pendingRings().at(-1).args.attempt).toBe(3);
  await s.ring(3);
  expect(hits).toHaveLength(3);
  expect(s.pendingRings()).toHaveLength(3);

  const refused = await setup();
  await refused.sent();
  answers = [() => new Response("", { status: 401 })];
  await refused.ring();
  expect(refused.tasks()[0].ringStatus).toBe("HTTP 401");
  expect(refused.pendingRings()).toHaveLength(1);
});

test("a redirect is not followed", async () => {
  const s = await setup();
  await s.sent();
  answers = [() => new Response(null, { status: 307, headers: { Location: `http://127.0.0.1:${server.port}/elsewhere` } })];
  await s.ring();
  expect(hits.map((h) => h.path)).toEqual(["/automations/webhook/routine-1"]);
  expect(s.tasks()[0].ringStatus).toBe("HTTP 307");
});

test("any other address is refused, before anything is sent", async () => {
  for (const bad of [
    "http://api2.cursor.sh/x",
    "https://127.0.0.1/x",
    "https://localhost/x",
    "https://169.254.169.254/latest",
    "https://api2.cursor.sh.evil.test/x",
    "https://evil.test/api2.cursor.sh",
    "https://api2.cursor.sh@evil.test/x",
    "https://me:pw@api2.cursor.sh/x",
    "https://api2.cursor.sh:8443/x",
    "not a url",
  ]) {
    expect(wakeUrlOf("grok_bot", bad)).toBeNull();
  }
  expect(wakeUrlOf("grok_bot", ` ${HOOK} `)).toBe(HOOK);
  expect(wakeUrlOf("grok_bot", "https://API2.cursor.sh:443/x")).toBe("https://api2.cursor.sh/x");
  expect(wakeUrlOf("muse", HOOK)).toBeNull();
  // One already saved is checked again when it is rung.
  const s = await setup({ url: "https://127.0.0.1/x" });
  await s.sent();
  let asked = 0;
  globalThis.fetch = async () => (asked++, new Response("ok"));
  await s.ring();
  expect(asked).toBe(0);
  expect(s.tasks()[0].ringStatus).toBe("webhook address not allowed");
});

test("a failure to connect or to answer says so without the address or the key", async () => {
  const ring = { kind: "grok_bot", url: HOOK, key: KEY, taskId: "t" };
  expect(await ringing.sendRing(ring, async () => { throw new Error(`no route to ${HOOK}`); })).toEqual({ kind: "retry", status: "could not connect" });
  expect(await ringing.sendRing(ring, async () => { throw new DOMException("late", "TimeoutError"); })).toEqual({ kind: "retry", status: "no answer in time" });
});

test("a claim ends the ringing, a retry already scheduled included", async () => {
  const s = await setup();
  await s.sent();
  await s.claim();
  await s.ring(2);
  await s.check("ring_again");
  expect(hits).toEqual([]);
  expect(s.pendingRings()).toHaveLength(1);
});

test("unclaimed: rung again after 2 minutes, failed after 5, and the mate is told once", async () => {
  const s = await setup();
  const start = Date.now();
  await s.sent();
  const timers = s.w.scheduled("mates/outsideRing:check");
  expect(timers.map((t) => t.args.at)).toEqual(["ring_again", "unclaimed"]);
  expect(s.delays).toEqual({ ring_again: 2 * MINUTE, unclaimed: 5 * MINUTE });
  setSystemTime(new Date(start + 2 * MINUTE));
  await s.check("ring_again");
  expect(s.pendingRings()).toHaveLength(2);
  // Once more, not a new round of retries.
  answers = [() => new Response("", { status: 503 })];
  await s.ring(s.pendingRings().at(-1).args.attempt);
  expect(s.pendingRings()).toHaveLength(2);
  await s.ring();
  setSystemTime(new Date(start + 5 * MINUTE));
  await s.check("unclaimed");
  await s.check("unclaimed");
  expect(s.tasks()[0].state).toBe("failed");
  expect(s.wakes()).toHaveLength(1);
  expect(s.wakes()[0]).toMatchObject({ type: "outside_task.update", idempotencyKey: `outside-task:${s.tasks()[0]._id}`, attributes: { state: "failed", from: "casuro" } });
  expect(s.wakes()[0].body).toContain("within 5 minutes.");
  expect(s.wakes()[0].body).not.toContain("could not be woken");
  expect(await s.claim()).toEqual({ ok: false, reason: "closed" });
});

test("claimed: 30 minutes from the claim to finish, then failed; finished in time, the timer does nothing", async () => {
  for (const finishes of [false, true]) {
    const s = await setup();
    await s.sent();
    const { claimId } = await s.claim();
    const timer = s.w.scheduled("mates/outsideRing:check").at(-1);
    expect(timer.args.at).toBe("unfinished");
    expect(s.delays.unfinished).toBe(30 * MINUTE);
    await s.check("unclaimed");
    expect(s.tasks()[0].state).toBe("working");
    if (finishes) await s.finish(claimId);
    await s.check("unfinished");
    expect(s.tasks()[0].state).toBe(finishes ? "completed" : "failed");
    expect(s.wakes()).toHaveLength(1);
    expect(s.wakes()[0].attributes.from).toBe(finishes ? "agent" : "casuro");
  }
});

test("the mate has ask_outside_agent only with an agent to ask, and it returns at once", async () => {
  const calls = [];
  const binding = {
    convex: () => ({ mutation: async (_ref, args) => (calls.push(args), { ok: true, approvalId: "a", agent: args.agent, woken: args.agent !== "Muse", sent: args.task === "Always" }) }),
    secret: () => SECRET,
    mateId: "mate_nora",
    budget: () => undefined,
  };
  const tool = (outsideAgents) => openerTools({ ...binding, outsideAgents }).find((t) => t.name === "ask_outside_agent");
  expect(tool(undefined)).toBeUndefined();
  expect(tool([])).toBeUndefined();
  const found = tool([{ name: "Grok", woken: true }]);
  expect(found.description).not.toContain("schedule");
  expect(found.description).toContain("Grok");
  const { output } = await found.run({ data: { agent: "Grok", task: BRIEF }, step: { do: (_name, fn) => fn() } });
  expect(calls[0]).toEqual({ secret: SECRET, mateId: "mate_nora", agent: "Grok", task: BRIEF });
  expect(output).toContain("Not sent yet");
  const always = (await found.run({ data: { agent: "Grok", task: "Always" }, step: { do: (_name, fn) => fn() } })).output;
  expect(JSON.parse(always)).toMatchObject({ approvalId: "a", next: expect.stringContaining("Sent: your owner always allows") });
  expect(always).not.toContain("Not sent yet");
  expect(output).not.toContain("schedule");
  // One nothing wakes: the mate is told before and after it asks.
  const slow = tool([{ name: "Grok", woken: true }, { name: "Muse", woken: false }]);
  expect(slow.description).toContain("Grok, Muse. Muse: looks for tasks only on its own schedule");
  expect((await slow.run({ data: { agent: "Muse", task: BRIEF }, step: { do: (_name, fn) => fn() } })).output).toContain("on its own schedule");
  // The chat finds the job's place by the id in this answer.
  const call = (toolName, value) => ({ type: "tool-call", toolName, result: { output: value } });
  const says = (...content) => ({ role: "assistant", content });
  const places = outsideCardPlaces([
    { role: "user", content: "Ask Grok" },
    says(call("ask_outside_agent", output)),
    says(call("ask_outside_agent", "Not asked: the task is empty."), call("bash", output)),
    says(call("ask_outside_agent", JSON.stringify({ approvalId: "b" })), call("ask_outside_agent", output)),
  ]);
  expect([...places]).toEqual([[1, ["a"]], [3, ["b"]]]);
});

test("a job's card follows the task, for its owner only, and holds nothing secret", async () => {
  const s = await setup();
  const { approvalId } = await s.ask();
  const card = (who = "noor") => job._handler(s.w.ctx(who), { approvalId });
  const texts = (who = "noor") => jobTexts._handler(s.w.ctx(who), { approvalId });
  expect(await card()).toBeNull();
  await s.answer(approvalId, "approved");
  expect(await card()).toMatchObject({ agentName: "Grok", agentKind: "grok_bot", title: "Find three venues in Denver for 40 people.", state: "submitted" });
  const { claimId } = await s.claim();
  expect(await card()).toMatchObject({ state: "working", claimedAt: expect.any(Number) });
  await s.finish(claimId);
  const done = await card();
  expect(done).toMatchObject({ state: "completed" });
  expect(done.why).toBeUndefined();
  expect(await texts()).toEqual({ brief: BRIEF, result: "Three venues", reason: undefined });
  expect(Object.keys(done).sort()).toEqual(["agentKind", "agentName", "claimedAt", "createdAt", "state", "title", "why"]);
  for (const who of ["john", null]) {
    expect(await card(who)).toBeNull();
    expect(await texts(who)).toBeNull();
  }
});

test("a job that failed says why on its card, and outlives its agent's name", async () => {
  const s = await setup();
  const { approvalId } = await s.ask();
  await s.answer(approvalId, "approved");
  await s.check("unclaimed");
  await s.w.ctx(null).db.delete(s.agentId);
  const card = await job._handler(s.w.ctx("noor"), { approvalId });
  expect(card).toMatchObject({ state: "failed", agentName: "A removed agent", agentKind: null });
  expect(card.why).toContain("did not pick up the task");
});

// ---- Muse (convex/lib/outsideKinds.ts) ----

test("Muse is never rung: its task waits, and fails after 24 hours without a word about an address", async () => {
  const s = await setup({ kind: "muse", url: null });
  expect(await s.ask()).toMatchObject({ ok: true, woken: false });
  await s.sent();
  expect(s.pendingRings()).toEqual([]);
  expect(s.w.scheduled("mates/outsideRing:check").map((t) => t.args.at)).toEqual(["unclaimed"]);
  expect(s.delays).toEqual({ unclaimed: 24 * 60 * MINUTE });
  // Even a stray ring sends nothing.
  await s.ring();
  expect(hits).toEqual([]);
  expect(s.tasks()[0].state).toBe("submitted");
  await s.check("unclaimed");
  expect(s.tasks()[0].state).toBe("failed");
  expect(s.wakes()[0].body).toBe("It did not pick up the task within 24 hours. Check that its schedule is still on.");
});

test("a task Muse claimed fails 60 minutes after the claim, not at the end of its day", async () => {
  const s = await setup({ kind: "muse", url: null });
  await s.sent();
  await s.claim();
  expect(s.delays.unfinished).toBe(60 * MINUTE);
  await s.check("unfinished");
  expect(s.wakes()[0].body).toBe("It took the task but did not finish within 60 minutes.");
});

test("one run of Muse takes every waiting task, oldest first", async () => {
  const s = await setup({ kind: "muse", url: null });
  for (const task of ["first", "second"]) await s.answer((await s.ask({ task })).approvalId, "approved");
  const done = [];
  for (let task = await s.next(); task; task = await s.next()) {
    done.push(task.brief);
    const { claimId } = await s.claim(task.taskId);
    await s.finish(claimId, task.taskId);
  }
  expect(done).toEqual(["first", "second"]);
  expect(s.wakes()).toHaveLength(2);
});

// ---- Always allow (mateOutsideAgents.autoSend) ----

const allow = (s, approvalId, over = {}, who = "noor") => decide._handler(s.w.ctx(who), { approvalId, decision: "approved", always: true, ...over });
const agentRow = (s) => s.w.b.tables.mateOutsideAgents.find((a) => a._id === s.agentId);

test("Always allow sends this task and the later ones, and leaves those already waiting", async () => {
  const s = await setup();
  await s.w.ctx(null).db.insert("pushDevices", { userId: "user_noor", token: "t" });
  const pushes = () => s.w.scheduled("mates/push:deliver").length;
  const first = await s.ask();
  expect(first).toMatchObject({ ok: true, sent: false });
  const waiting = await s.ask({ task: "Waiting" });
  await allow(s, first.approvalId);
  expect(agentRow(s).autoSend).toBe(true);
  expect(pushes()).toBe(2);
  expect(s.tasks().map((t) => t.brief)).toEqual([BRIEF]);
  const pending = () => pendingForOwner._handler(s.w.ctx("noor"), { organizationId: ORG });
  expect(await pending()).toMatchObject([{ approvalId: waiting.approvalId, outsideAgentAutoSend: true }]);
  // Asked for again, it is still the one that waits.
  expect(await s.ask({ task: "Waiting" })).toMatchObject({ approvalId: waiting.approvalId, sent: false });

  const later = await s.ask({ task: "Later" });
  expect(later).toMatchObject({ ok: true, sent: true, woken: true });
  expect(s.tasks().map((t) => t.brief)).toEqual([BRIEF, "Later"]);
  expect(await pending()).toHaveLength(1);
  expect(pushes()).toBe(2);
  expect(s.pendingRings()).toHaveLength(2);
  expect(await job._handler(s.w.ctx("noor"), { approvalId: later.approvalId })).toMatchObject({ state: "submitted", title: "Later" });
  const card = s.w.b.tables.mateBoardCards.find((c) => c.title === "Later");
  expect(card.work).toMatchObject({ state: "sent" });
  expect(card.waitingUserId).toBeUndefined();
});

test("sent without asking, a repeat of the call sends once until the task is done", async () => {
  const s = await setup();
  await s.w.ctx(null).db.patch(s.agentId, { autoSend: true });
  const one = await s.ask();
  expect(await s.ask()).toEqual(one);
  const { claimId } = await s.claim();
  expect(await s.ask()).toEqual(one);
  expect(s.tasks()).toHaveLength(1);
  expect(s.w.b.tables.mateBoardCards).toHaveLength(1);
  expect(s.w.b.tables.mateApprovalRequests).toHaveLength(1);
  await s.finish(claimId);
  const next = await s.ask();
  expect(next.sent).toBe(true);
  expect(next.approvalId).not.toBe(one.approvalId);
  expect(s.tasks()).toHaveLength(2);
});

test("always is refused with a no, on another kind of request, and from anyone but the owner", async () => {
  const s = await setup();
  const { approvalId } = await s.ask();
  await expect(allow(s, approvalId, { decision: "denied" })).rejects.toThrow("Only a task to an agent outside Mates");
  await expect(allow(s, approvalId, {}, "john")).rejects.toThrow("Only the mate's owner");
  const { outsideAgentId, ...channel } = s.w.b.tables.mateApprovalRequests[0];
  const other = await s.w.ctx(null).db.insert("mateApprovalRequests", { ...channel, _id: undefined, channelId: "mateChannels:x", scope: "calendar" });
  await expect(allow(s, other)).rejects.toThrow("Only a task to an agent outside Mates");
  expect(outsideAgentId).toBe(s.agentId);
  expect(agentRow(s).autoSend).toBeUndefined();
  expect(s.w.b.tables.mateApprovalRequests.map((r) => r.status)).toEqual(["pending", "pending"]);
  expect(s.tasks()).toEqual([]);
});

test("it is that agent's alone, and turned off again it asks", async () => {
  const s = await setup();
  await connectAgentFor(s.w.ctx(null), { organizationId: ORG, ownerId: "user_noor", kind: "muse", name: "Muse" });
  await allow(s, (await s.ask()).approvalId);
  expect(await s.ask({ agent: "Muse", task: "Other" })).toMatchObject({ ok: true, sent: false });
  await s.w.ctx(null).db.patch(s.agentId, { autoSend: false });
  expect(await s.ask({ task: "Again" })).toMatchObject({ ok: true, sent: false });
  expect(s.tasks()).toHaveLength(1);
});

test("for someone suspended, or for an agent turned off, nothing is sent and no card is left", async () => {
  const s = await setup();
  await s.w.ctx(null).db.patch(s.agentId, { autoSend: true });
  const people = s.w.b.tables.users;
  people.forEach((u) => (u.suspendedAt = 1));
  expect((await s.ask()).ok).toBe(false);
  people.forEach((u) => delete u.suspendedAt);
  await s.w.ctx(null).db.patch(s.agentId, { enabled: false });
  expect((await s.ask()).ok).toBe(false);
  expect(s.tasks()).toEqual([]);
  expect(s.w.b.tables.mateBoardCards ?? []).toEqual([]);
  expect(s.w.b.tables.mateApprovalRequests ?? []).toEqual([]);
});

test("with 20 tasks unfinished the next one is asked about, and one finished lets them go again", async () => {
  const s = await setup();
  await s.w.ctx(null).db.patch(s.agentId, { autoSend: true });
  for (let i = 0; i < 20; i++) expect((await s.ask({ task: `Task ${i}` })).sent).toBe(true);
  // Taken is not finished.
  const { claimId } = await s.claim();
  for (let i = 20; i < 25; i++) expect(await s.ask({ task: `Task ${i}` })).toMatchObject({ ok: true, sent: false });
  expect(await s.ask({ task: "Task 25" })).toMatchObject({ ok: false, reason: expect.stringContaining("already wait") });
  expect(await s.ask({ task: "Task 3" })).toMatchObject({ ok: true, sent: true });
  expect(s.tasks()).toHaveLength(20);
  await s.finish(claimId);
  await s.answer(s.w.b.tables.mateApprovalRequests.find((r) => r.status === "pending")._id, "denied");
  expect(await s.ask({ task: "Task 26" })).toMatchObject({ ok: true, sent: true });
  expect(s.tasks()).toHaveLength(21);
});

test("five tasks waiting for a yes do not block one that needs none", async () => {
  const s = await setup();
  await connectAgentFor(s.w.ctx(null), { organizationId: ORG, ownerId: "user_noor", kind: "muse", name: "Muse" });
  for (let i = 0; i < 5; i++) expect(await s.ask({ agent: "Muse", task: `Wait ${i}` })).toMatchObject({ ok: true, sent: false });
  await s.w.ctx(null).db.patch(s.agentId, { autoSend: true });
  expect(await s.ask()).toMatchObject({ ok: true, sent: true });
  expect(await s.ask({ agent: "Muse", task: "Wait 5" })).toMatchObject({ ok: false });
  expect(s.tasks()).toHaveLength(1);
});
