import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import * as fromMac from "../apps/web/convex/mates/phoneFromMac.ts";
import * as phone from "../apps/web/convex/mates/phone.ts";
import { placeCall } from "../apps/agents/flue/src/channels/phone.ts";
import { deliverCallReport } from "../apps/agents/phone/src/mate-link.ts";
import { Db } from "./phone-db.mjs";

// A call by a mate at work on its owner's Mac (convex/mates/phoneFromMac.ts): placed by the host's own
// phone_call code, once for a key, and what came of it worked by the Mac or by the mate in Casuro, never
// by both. The host, OpenAI's route and LiveKit are stand-ins: nothing rings.

const NUMBER = "+14155550100", OWNER = "+16505550123", GUEST = "+12125550199";
const ENV = { FLUE_AGENT_SECRET: "glue", FLUE_MATE_URL: "https://flue.test", FLUE_MATE_TOKEN: "t", PHONE_OPENAI_SIP_URL: "https://phone.test", CONVEX_URL: "https://convex.test", LIVEKIT_URL: "wss://livekit.test", LIVEKIT_API_KEY: "k", LIVEKIT_API_SECRET: "a livekit secret of some length" };
const kept = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
const realFetch = globalThis.fetch;
beforeAll(() => { Object.assign(process.env, ENV); });
afterAll(() => { for (const [name, value] of Object.entries(kept)) value === undefined ? delete process.env[name] : (process.env[name] = value); });
beforeEach(() => { process.env.FLUE_MATE_URL = ENV.FLUE_MATE_URL; });
afterEach(() => { globalThis.fetch = realFetch; });

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function world({ route = "openai", verified = true, line = true } = {}) {
  const modules = { "mates/phoneFromMac": fromMac, "mates/phone": phone };
  const w = { subject: "clerk-owner", rings: [], asks: [], signals: [], scheduled: [], lose: false };
  w.db = new Db({
    users: [{ _id: "users:owner", clerkId: "clerk-owner" }, { _id: "users:other", clerkId: "clerk-other" }],
    organizations: [{ _id: "organizations:team", plan: "enterprise" }],
    memberships: ["owner", "other"].map((who) => ({ _id: `memberships:${who}`, orgId: "organizations:team", userId: `users:${who}`, status: "active" })),
    mates: [{ _id: "mates:ivy", organizationId: "organizations:team", ownerId: "users:owner", name: "Ivy", instructions: "" }],
    matePhoneNumbers: line ? [{ _id: "matePhoneNumbers:ivy", organizationId: "organizations:team", ownerId: "users:owner", mateId: "mates:ivy", status: "active", phoneNumber: NUMBER, callRoute: route, enabledAt: 0, ...(verified ? { ownerCallerNumber: OWNER } : {}) }] : [],
  });
  const run = (fn, args) => { const [module, name] = getFunctionName(fn).split(":"); return modules[module][name]._handler(w.ctx, args); };
  // One mutation at a time, as Convex has it.
  let last = Promise.resolve();
  const inTurn = (fn, args) => (last = last.catch(() => {}).then(() => run(fn, args)));
  w.ctx = {
    db: w.db, runQuery: run, runMutation: inTurn,
    auth: { getUserIdentity: async () => (w.subject ? { subject: w.subject } : null) },
    scheduler: { // Product events ride beside the calls; they are not this test's.
      runAfter: async (delay, fn, args) => void (getFunctionName(fn).startsWith("analytics/") || w.scheduled.push({ name: getFunctionName(fn), delay, args })),
    },
  };
  globalThis.fetch = async (address, init) => {
    const request = address instanceof Request ? address : null;
    const url = new URL(request ? request.url : String(address));
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url.hostname === "convex.test") return json(200, { status: "success", value: await phone.prepareOutboundForAgent._handler(w.ctx, body.args[0]), logLines: [] });
    if (url.hostname === "phone.test") { w.rings.push(`openai-sip:out-${body.key}`); return json(200, { placed: true }); }
    if (url.hostname === "livekit.test") { w.rings.push(body.name); return json(200, { sid: "RM_1", name: body.name }); }
    if (url.pathname === "/jobs/mate-phone-call") {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer t");
      w.asks.push(body);
      const answer = await placeCall(body.mateId, body, async (_name, work) => await work(), body.ring);
      if (w.lose) throw new Error("the connection was lost");
      return json(200, answer);
    }
    if (url.pathname.startsWith("/agents/mate/")) { w.signals.push(body); return json(200, {}); }
    throw new Error(`unexpected ${url}`);
  };
  w.call = (more = {}) => fromMac.call._handler(w.ctx, { mateId: "mates:ivy", key: "k1", reason: "The report is done.", briefing: "Tell them.", initiative: "owner", ...more });
  w.end = async (room = w.rings[0]) => {
    await phone.startCallForAgent._handler(w.ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "outbound", otherParty: OWNER, role: "owner", livekitRoom: room });
    w.scheduled.length = 0;
    return await phone.finishCallForAgent._handler(w.ctx, { secret: "glue", livekitRoom: room, seconds: 30, outcome: "answered", summary: "They said yes.", transcript: [{ speaker: "caller", text: "Yes.", at: 1 }], usage: {} });
  };
  w.finished = () => fromMac.finished._handler(w.ctx, { mateId: "mates:ivy" });
  w.take = (key = "k1") => fromMac.take._handler(w.ctx, { mateId: "mates:ivy", key });
  return w;
}

for (const route of ["openai", "livekit"]) {
  test(`${route}: with no number the owner's verified phone rings, once for a key`, async () => {
    const w = world({ route });
    const first = await w.call();
    expect(first).toMatchObject({ placed: true, to: OWNER, from: NUMBER });
    expect(await w.call({ to: GUEST })).toEqual(first);
    expect(w.rings).toHaveLength(1);
    expect((await w.call({ key: "k2", to: "(212) 555-0199" })).to).toBe(GUEST);
    expect(w.rings).toHaveLength(2);
  });

  test(`${route}: what came of it is the Mac's, and the phone agent has nothing to send`, async () => {
    const w = world({ route });
    await w.call();
    expect(await w.finished()).toEqual([]);
    const closed = await w.end();
    expect(closed).toMatchObject({ mateId: "mates:ivy", report: null });
    expect(await deliverCallReport(closed.mateId, closed.report, () => {})).toBe(false);
    const [one] = await w.finished();
    expect(one).toMatchObject({ key: "k1", type: "phone.call", attributes: { direction: "outbound", outcome: "answered" } });
    expect(JSON.parse(one.body)).toMatchObject({ summary: "They said yes.", transcript: [{ speaker: "caller", text: "Yes." }] });
    expect(await w.take()).toBe(true);
    expect(await w.take()).toBe(false);
    expect(await w.finished()).toEqual([]);
    // The backstop comes by after ten minutes and finds it taken.
    const [{ name, delay, args }] = w.scheduled;
    expect([name, delay]).toEqual(["mates/phone:deliverReport", 10 * 60_000]);
    await phone.deliverReport._handler(w.ctx, args);
    expect(w.signals).toEqual([]);
  });
}

test("an answer lost on the way is not asked for again, and the call is still reported", async () => {
  const w = world();
  w.lose = true;
  const told = await w.call();
  expect(told).toMatchObject({ placed: false, reason: expect.stringContaining("may not have been placed") });
  w.lose = false;
  expect(await w.call()).toEqual(told);
  expect([w.asks.length, w.rings.length]).toEqual([1, 1]);
  await w.end();
  expect((await w.finished()).map((c) => c.key)).toEqual(["k1"]);
});

test("the same key asked twice at once rings once and both hear the same", async () => {
  const w = world();
  // The second looks for the answer once a second, which here is at once.
  const real = globalThis.setTimeout, clock = spyOn(globalThis, "setTimeout").mockImplementation((act, ms, ...rest) => real(act, ms === 1_000 ? 0 : ms, ...rest));
  const [a, b] = await Promise.all([w.call(), w.call()]).finally(() => clock.mockRestore());
  expect(a.placed).toBe(true);
  expect(b).toEqual(a);
  expect(w.rings).toHaveLength(1);
});

test("one no Mac took goes to the mate in Mates, and no Mac can take it after that", async () => {
  const w = world();
  await w.call();
  await w.end();
  const { args } = w.scheduled[0];
  // While the host has it, before Convex hears that it did.
  const { fetch } = globalThis;
  let during;
  globalThis.fetch = async (...asked) => { during = [await w.take(), await w.finished()]; return await fetch(...asked); };
  await phone.deliverReport._handler(w.ctx, args);
  expect(during).toEqual([false, []]);
  expect(w.signals).toMatchObject([{ kind: "signal", type: "phone.call" }]);
  expect(await w.take()).toBe(false);
});

test("a call the phone agent never closed waits for the Mac first too", async () => {
  const w = world();
  await w.call();
  const callId = await phone.startCallForAgent._handler(w.ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "outbound", otherParty: OWNER, role: "owner", livekitRoom: w.rings[0] });
  w.scheduled.length = 0;
  await phone.closeStaleCall._handler(w.ctx, { callId });
  expect(w.scheduled.map((s) => s.delay)).toEqual([10 * 60_000]);
  expect(await w.take()).toBe(true);
});

test("a refusal is said in words and rings nobody", async () => {
  expect(await world({ verified: false }).call()).toMatchObject({ placed: false, reason: expect.stringContaining("not verified their phone") });
  expect(await world({ line: false }).call()).toEqual({ placed: false, reason: "This mate has no phone number." });
  const w = world();
  // The tool's own rules: on its own initiative, only the owner.
  expect(await w.call({ to: GUEST, initiative: "mine" })).toMatchObject({ placed: false, reason: expect.stringContaining("only the owner") });
  delete process.env.FLUE_MATE_URL;
  expect(await w.call({ key: "k2" })).toMatchObject({ placed: false, reason: "Calls are not set up on this server." });
  expect(w.rings).toEqual([]);
});

test("a host that does not know the job rang nobody; one that broke may have", async () => {
  const w = world();
  globalThis.fetch = async () => new Response("", { status: 404 });
  expect((await w.call()).reason).toContain("nothing rang");
  globalThis.fetch = async () => new Response("", { status: 502 });
  expect((await w.call({ key: "k2" })).reason).toContain("may not have been placed");
});

test("only the mate's owner calls, reads or takes", async () => {
  const w = world();
  await w.call();
  await w.end();
  for (const subject of ["clerk-other", null]) {
    w.subject = subject;
    await expect(w.call({ key: "k3" })).rejects.toThrow("Not authorized");
    await expect(w.take()).rejects.toThrow("Not authorized");
    expect(await w.finished()).toEqual([]);
    expect(await fromMac.recent._handler(w.ctx, { mateId: "mates:ivy" })).toEqual([]);
  }
  w.subject = "clerk-owner";
  expect(await fromMac.recent._handler(w.ctx, { mateId: "mates:ivy" })).toMatchObject([{ direction: "outbound", outcome: "answered", summary: "They said yes." }]);
});
