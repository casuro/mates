import { test, expect, beforeAll, afterAll } from "bun:test";
import {
  call,
  calls,
  checkPinForAgent,
  clearPin,
  callCostRows,
  claimOutboundForAgent,
  closeStaleCall,
  callsForAgent,
  deliverReport,
  markReportedForAgent,
  REPORT_RETRY_MS,
  OWNER_AWAY_AFTER_MS,
  SELF_RING_EVERY_MS,
  hourIn,
  selfRingRefusal,
  reportContext,
  reportDelivered,
  reportFailed,
  markReleasing,
  phoneLineFor,
  releaseLinesForOwner,
  prepareOutboundForAgent,
  PURCHASE_LOCK_MS,
  finishCallForAgent,
  line,
  reserve,
  resolveForAgent,
  setCallRoute,
  setPin,
  startCallForAgent,
  startOwnerVerification,
  verifyOwnerForAgent,
} from "../apps/web/convex/mates/phone.ts";
import { phoneBill, phoneEligibility } from "../apps/web/convex/billing/phonePrice.ts";
import { formatUsNumber, normalizeUsNumber } from "../apps/web/convex/lib/matePhone.ts";
import { Db } from "./phone-db.mjs";

const MATE_NUMBER = "+14155550100";
const OWNER_PHONE = "+16505550123";

function context() {
  const scheduled = [];
  return {
    auth: { getUserIdentity: async () => ({ subject: "clerk-owner" }) },
    // Product events (analytics/events.ts) ride beside the calls these tests are about; leave them out.
    scheduler: { runAfter: async (delay, fn, args) => void (getFunctionName(fn) === "analytics/events:sendProductEvent" || scheduled.push({ fn, args, delay })) },
    scheduled,
    db: new Db({
      users: [{ _id: "users:owner", clerkId: "clerk-owner", firstName: "Ada", lastName: "Lovelace" }],
      organizations: [{ _id: "organizations:team" }],
      memberships: [{ _id: "memberships:owner", orgId: "organizations:team", userId: "users:owner", status: "active" }],
      mates: [{ _id: "mates:ivy", organizationId: "organizations:team", ownerId: "users:owner", name: "Ivy", instructions: "Help Ada." }],
      matePhoneNumbers: [
        {
          _id: "matePhoneNumbers:ivy",
          organizationId: "organizations:team",
          ownerId: "users:owner",
          mateId: "mates:ivy",
          status: "active",
          phoneNumber: MATE_NUMBER,
          telnyxNumberId: "tx_1",
          enabledAt: Date.now(),
        },
      ],
    }),
  };
}

let savedSecret;
beforeAll(() => {
  savedSecret = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = savedSecret;
});

const resolve = (ctx, caller) => resolveForAgent._handler(ctx, { secret: "glue", dialled: MATE_NUMBER, caller });

test("US numbers normalise from what people type and carriers send", () => {
  expect(normalizeUsNumber("(415) 555-0100")).toBe(MATE_NUMBER);
  expect(normalizeUsNumber("14155550100")).toBe(MATE_NUMBER);
  expect(normalizeUsNumber("+1 415 555 0100")).toBe(MATE_NUMBER);
  expect(normalizeUsNumber("anonymous")).toBeNull();
  expect(normalizeUsNumber("+441632960000")).toBeNull();
  expect(normalizeUsNumber("1055550100")).toBeNull();
  expect(formatUsNumber(MATE_NUMBER)).toBe("(415) 555-0100");
});

test("anybody's mate may have a number, and it is billed on nothing", () => {
  expect(phoneEligibility({})).toEqual({ ok: true });
  expect(phoneBill({})).toBeNull();
});

test("a caller is a guest until the owner verifies their phone", async () => {
  const ctx = context();
  const guest = await resolve(ctx, OWNER_PHONE);
  expect(guest.role).toBe("guest");
  expect(guest.mateName).toBe("Ivy");
  expect(guest.ownerName).toBe("Ada Lovelace");
  expect(guest.refusal).toBeNull();
  expect(await resolveForAgent._handler(ctx, { secret: "glue", dialled: "+14155550199", caller: OWNER_PHONE })).toBeNull();
});

test("the owner proves their phone with the code shown in Mates", async () => {
  const ctx = context();
  const { code, callNumber } = await startOwnerVerification._handler(ctx, { mateId: "mates:ivy" });
  expect(callNumber).toBe(MATE_NUMBER);
  expect((await resolve(ctx, OWNER_PHONE)).verifying).toBe(true);

  const wrong = code === "000000" ? "111111" : "000000";
  expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: OWNER_PHONE, code: wrong }))
    .toEqual({ ok: false, reason: "wrong_code" });
  expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: "anonymous", code }))
    .toEqual({ ok: false, reason: "withheld" });
  const spoken = `the code is ${code[0]} ${code.split("").join(" ")}`;
  expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: OWNER_PHONE, code: spoken }))
    .toEqual({ ok: true });

  expect((await resolve(ctx, OWNER_PHONE)).role).toBe("owner");
  expect((await resolve(ctx, "+12125550199")).role).toBe("guest");
  // The code is spent.
  expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: "+12125550199", code }))
    .toEqual({ ok: false, reason: "no_verification" });
});

test("three wrong codes end the verification", async () => {
  const ctx = context();
  const { code } = await startOwnerVerification._handler(ctx, { mateId: "mates:ivy" });
  const wrong = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 2; i++) {
    expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: OWNER_PHONE, code: wrong }))
      .toEqual({ ok: false, reason: "wrong_code" });
  }
  expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: OWNER_PHONE, code: wrong }))
    .toEqual({ ok: false, reason: "too_many_failures" });
  expect(await verifyOwnerForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", caller: OWNER_PHONE, code }))
    .toEqual({ ok: false, reason: "no_verification" });
});

test("the PIN is checked, never shown, and locks after five misses", async () => {
  const ctx = context();
  await expect(setPin._handler(ctx, { mateId: "mates:ivy", pin: "12" })).rejects.toThrow("four digits");
  await setPin._handler(ctx, { mateId: "mates:ivy", pin: "4821" });
  const view = await line._handler(ctx, { mateId: "mates:ivy" });
  expect(view.line.hasPin).toBe(true);
  expect(JSON.stringify(view)).not.toContain("4821");
  expect(view.line.pinHash).toBeUndefined();

  const check = (pin) => checkPinForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", pin });
  expect(await check("4 8 2 1")).toEqual({ ok: true });
  // A stutter before the PIN is not a wrong PIN: the last four digits count.
  expect(await check("4, 4 8 2 1")).toEqual({ ok: true });
  for (let i = 0; i < 4; i++) expect(await check("0000")).toEqual({ ok: false, reason: "wrong_pin" });
  expect(await check("0000")).toEqual({ ok: false, reason: "locked" });
  expect(await check("4821")).toEqual({ ok: false, reason: "locked" });

  // The owner may drop the PIN; the line then relies on the verified phone alone.
  await clearPin._handler(ctx, { mateId: "mates:ivy" });
  expect((await line._handler(ctx, { mateId: "mates:ivy" })).line).toMatchObject({ hasPin: false, pinLockedUntil: null });
  expect(await check("4821")).toEqual({ ok: false, reason: "no_pin" });
});

test("a mate holds one number, and a second click buys nothing", async () => {
  const ctx = context();
  const hold = (mateId, phoneNumber) => reserve._handler(ctx, { ownerId: "users:owner", mateId, phoneNumber, agreedBy: "users:owner", terms: {} });
  await expect(hold("mates:ivy", "+14155550111")).rejects.toThrow("already has a phone number");
  ctx.db.rows.mates.push({ _id: "mates:max", organizationId: "organizations:team", ownerId: "users:owner", name: "Max", instructions: "" });
  await expect(hold("mates:max", MATE_NUMBER)).rejects.toThrow("taken");
  const id = await hold("mates:max", "+14155550111");
  // Held with who asked for it.
  expect(await ctx.db.get(id)).toMatchObject({ status: "provisioning", agreedBy: "users:owner" });
  expect(typeof (await ctx.db.get(id)).agreedAt).toBe("number");
  await expect(hold("mates:max", "+14155550112")).rejects.toThrow("already has a phone number");
});

test("one purchase at a time per organization, so two cannot share one charge", async () => {
  const ctx = context();
  const agreement = { by: "users:owner" };
  ctx.db.rows.mates.push(
    { _id: "mates:max", organizationId: "organizations:team", ownerId: "users:owner", name: "Max", instructions: "" },
    { _id: "mates:zed", organizationId: "organizations:team", ownerId: "users:owner", name: "Zed", instructions: "" },
  );
  const first = await reserve._handler(ctx, { ownerId: "users:owner", mateId: "mates:max", phoneNumber: "+14155550111", agreement });
  await expect(reserve._handler(ctx, { ownerId: "users:owner", mateId: "mates:zed", phoneNumber: "+14155550112", agreement })).rejects.toThrow("being set up");
  // A purchase that crashed stops holding the turn after a while.
  await ctx.db.patch(first, { enabledAt: Date.now() - PURCHASE_LOCK_MS - 1 });
  expect(await reserve._handler(ctx, { ownerId: "users:owner", mateId: "mates:zed", phoneNumber: "+14155550112", agreement })).toBeTruthy();
});

test("an owner who left the organization is refused", async () => {
  const left = context();
  left.db.rows.memberships[0].status = "inactive";
  expect((await resolve(left, OWNER_PHONE)).refusal).toContain("not taking calls");

});

test("a call is recorded once from connect to hang-up", async () => {
  const ctx = context();
  const args = { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+1 (212) 555-0199", role: "guest", livekitRoom: "phone-_+12125550199_abc" };
  const id = await startCallForAgent._handler(ctx, args);
  expect(await startCallForAgent._handler(ctx, args)).toBe(id);
  await finishCallForAgent._handler(ctx, {
    secret: "glue",
    livekitRoom: args.livekitRoom,
    seconds: 61.6,
    outcome: "message",
    summary: "Asked Ada to call back about the lease.",
    transcript: [{ speaker: "caller", text: "Is Ada there?", at: 1 }],
  });
  const [listed] = await calls._handler(ctx, { mateId: "mates:ivy" });
  expect(listed).toMatchObject({ otherParty: "+12125550199", seconds: 62, outcome: "message", mateId: "mates:ivy" });
  // The list travels light; the transcript comes with one call at a time.
  expect(listed.transcript).toBeUndefined();
  expect(listed.transcriptLines).toBe(1);
  expect((await call._handler(ctx, { callId: id })).transcript).toHaveLength(1);
});

test("switching off twice changes the line once", async () => {
  const ctx = context();
  const releaseAt = Date.now() + 86_400_000;
  expect(await markReleasing._handler(ctx, { numberId: "matePhoneNumbers:ivy", releaseAt })).toBe(true);
  expect(await markReleasing._handler(ctx, { numberId: "matePhoneNumbers:ivy", releaseAt: releaseAt + 1 })).toBe(false);
  const row = await ctx.db.get("matePhoneNumbers:ivy");
  expect(row).toMatchObject({ status: "releasing", releaseAt });
  // Still answers until the paid period ends.
  expect((await resolve(ctx, OWNER_PHONE))?.mateName).toBe("Ivy");
});

test("agent calls need the server secret", async () => {
  const ctx = context();
  await expect(resolveForAgent._handler(ctx, { secret: "nope", dialled: MATE_NUMBER, caller: OWNER_PHONE })).rejects.toThrow("Invalid server secret");
});

test("a call out needs a live line, a US number, and a paying owner", async () => {
  const ctx = context();
  const prepare = (to) => prepareOutboundForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy", to });
  expect(await prepare("+44 20 7946 0000")).toMatchObject({ ok: false });
  expect(await prepare(MATE_NUMBER)).toMatchObject({ ok: false });
  expect(await prepare("(212) 555-0199")).toEqual({ ok: true, from: MATE_NUMBER, to: "+12125550199", isOwner: false, route: "livekit" });
  await ctx.db.patch("matePhoneNumbers:ivy", { ownerCallerNumber: OWNER_PHONE });
  expect(await prepare(OWNER_PHONE)).toMatchObject({ ok: true, isOwner: true });
  expect(await phoneLineFor(ctx, await ctx.db.get("mates:ivy"))).toEqual({ number: MATE_NUMBER, ownerNumber: OWNER_PHONE });

  ctx.db.rows.memberships[0].status = "inactive";
  expect(await prepare(OWNER_PHONE)).toMatchObject({ ok: false, reason: expect.stringContaining("member") });
  ctx.db.rows.mates.push({ _id: "mates:max", organizationId: "organizations:team", ownerId: "users:owner", name: "Max", instructions: "" });
  expect(await prepareOutboundForAgent._handler(ctx, { secret: "glue", mateId: "mates:max", to: OWNER_PHONE })).toMatchObject({ ok: false });
  expect(await phoneLineFor(ctx, await ctx.db.get("mates:max"))).toBeNull();
});

test("a call through OpenAI is claimed once, and nobody is rung twice at a time", async () => {
  const ctx = context();
  const claim = (key, to = "+12125550199") => claimOutboundForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", to, role: "guest", livekitRoom: `openai-sip:out-${key}` });
  await expect(claim("a")).rejects.toThrow("does not call out through OpenAI");
  expect(await setCallRoute._handler(ctx, { phoneNumber: MATE_NUMBER, route: "openai" })).toMatchObject({ mateId: "mates:ivy" });
  expect(await prepareOutboundForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy", to: "+12125550199" })).toMatchObject({ ok: true, route: "openai" });
  expect(await resolve(ctx, OWNER_PHONE)).toMatchObject({ route: "openai" });

  expect(await claim("a")).toEqual({ claimed: true });
  expect(await claim("a")).toEqual({ claimed: false, why: "same_call" });
  expect(await claim("b")).toEqual({ claimed: false, why: "already_calling" });
  expect(await claim("c", "+13125550199")).toEqual({ claimed: true });
  expect(ctx.db.rows.matePhoneCalls.map((c) => [c.direction, c.otherParty])).toEqual([["outbound", "+12125550199"], ["outbound", "+13125550199"]]);

  const finish = (outcome) => finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: "openai-sip:out-a", seconds: 0, outcome });
  // It may still be ringing, so the next one waits; then it cannot be.
  await finish("unclear");
  expect(await claim("d")).toEqual({ claimed: false, why: "already_calling" });
  ctx.db.rows.matePhoneCalls[0].startedAt -= 6 * 60_000;
  expect(await claim("d")).toEqual({ claimed: true });
  // Known to be over is enough by itself, and the first key stays spent.
  await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: "openai-sip:out-d", seconds: 0, outcome: "missed" });
  expect(await claim("e")).toEqual({ claimed: true });
  expect(await claim("a")).toEqual({ claimed: false, why: "same_call" });

  await setCallRoute._handler(ctx, { phoneNumber: MATE_NUMBER, route: "livekit" });
  expect(await resolve(ctx, OWNER_PHONE)).toMatchObject({ route: "livekit" });
});

test("asking for a call through OpenAI again keeps its key, and a refusal is not asked again", async () => {
  const seen = [];
  const replies = [503, 200, 401];
  const server = Bun.serve({ port: 0, fetch: async (request) => {
    seen.push({ key: (await request.json()).key, auth: request.headers.get("authorization") });
    return Response.json({ placed: true }, { status: replies.shift() });
  } });
  const job = { direction: "outbound", key: "k-0123456789abcdef", from: MATE_NUMBER, to: "+12125550199", reason: "r", briefing: "b" };
  const saved = process.env.PHONE_OPENAI_SIP_URL;
  try {
    delete process.env.PHONE_OPENAI_SIP_URL;
    expect(await askForDirectCall(job, 1)).toMatchObject({ placed: false });
    process.env.PHONE_OPENAI_SIP_URL = `http://127.0.0.1:${server.port}/`;
    expect(await askForDirectCall(job, 1)).toEqual({ placed: true });
    expect(seen).toEqual([{ key: job.key, auth: "Bearer glue" }, { key: job.key, auth: "Bearer glue" }]);
    expect(await askForDirectCall(job, 1)).toMatchObject({ placed: false, reason: expect.stringContaining("401") });
    expect(seen.length).toBe(3);
  } finally {
    server.stop(true);
    if (saved === undefined) delete process.env.PHONE_OPENAI_SIP_URL;
    else process.env.PHONE_OPENAI_SIP_URL = saved;
  }
});

test("a call is priced by the minute, one ledger row per provider", () => {
  const rows = callCostRows(
    { direction: "inbound", seconds: 120, carrier: "telnyx" },
    { stt: { model: "deepgram/nova-3", seconds: 110 }, tts: { model: "cartesia/sonic-3", seconds: 50 }, llm: { model: "openai/gpt-4.1-mini", inputTokens: 900, outputTokens: 120 } },
  );
  expect(rows.map((r) => r.component)).toEqual(["telnyx", "livekit", "stt", "tts", "llm"]);
  const usd = Object.fromEntries(rows.map((r) => [r.component, Math.round(r.costUsd * 1e6) / 1e6]));
  expect(usd).toEqual({ telnyx: 0.0064, livekit: 0.028, stt: 0.0088, tts: 0.025, llm: 0.003 });
  expect(rows.find((r) => r.component === "llm")).toMatchObject({ inputTokens: 900, outputTokens: 120, quantity: 120 });
  // Two minutes of talk comes to about a credit: the published "about half a credit a minute".
  expect(Object.values(usd).reduce((a, b) => a + b, 0)).toBeCloseTo(0.0712, 4);
  expect(callCostRows({ direction: "outbound", seconds: 60, carrier: "telnyx" }, {}).map((r) => r.costUsd)).toEqual([0.005, 0.014]);
  // The fillers a speech-to-speech call says through OpenAI's TTS are OpenAI's row, at OpenAI's rate.
  const direct = callCostRows({ direction: "inbound", seconds: 60, carrier: "plivo" }, { tts: { model: "openai/gpt-4o-mini-tts", seconds: 20, provider: "openai" } });
  expect(direct.find((r) => r.component === "tts")).toMatchObject({ provider: "openai", model: "openai/gpt-4o-mini-tts", quantity: 20 });
  expect(direct.find((r) => r.component === "tts").costUsd).toBeCloseTo(0.005, 6);
});

test("a Plivo number's minutes are Plivo's row, at Plivo's rates", () => {
  const carrierRow = (direction) => callCostRows({ direction, seconds: 60, carrier: "plivo" }, {})[0];
  expect(carrierRow("inbound")).toMatchObject({ component: "plivo", provider: "plivo", model: "inbound", costUsd: 0.0028 });
  expect(carrierRow("outbound")).toMatchObject({ component: "plivo", provider: "plivo", model: "outbound", costUsd: 0.0046 });
});

test("a speech-to-speech model served on our OpenAI key is OpenAI's row, at the model's rate", () => {
  const llm = (provider) =>
    callCostRows({ direction: "inbound", seconds: 60, carrier: "telnyx" }, { llm: { model: "openai/gpt-realtime-2.1", inputTokens: 1, outputTokens: 1, provider } }).find(
      (r) => r.component === "llm",
    );
  expect(llm("openai")).toMatchObject({ provider: "openai", model: "openai/gpt-realtime-2.1" });
  expect(llm("openai").costUsd).toBeCloseTo(0.0676, 6);
  expect(llm(undefined).provider).toBe("livekit-inference");
});

test("Grok Voice calls use its LiveKit duration rate", () => {
  const row = callCostRows(
    { direction: "inbound", seconds: 60, carrier: "telnyx" },
    { llm: { model: "xai/grok-voice-3.0", inputTokens: 0, outputTokens: 0 } },
  ).find((entry) => entry.component === "llm");
  expect(row).toMatchObject({ provider: "livekit-inference", model: "xai/grok-voice-3.0", costUsd: 0.08 });
});

test("finishing a call writes its cost rows once", async () => {
  const ctx = context();
  const room = "phone-_+12125550199_cost";
  await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+12125550199", role: "guest", livekitRoom: room });
  const finish = () => finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: room, seconds: 60, outcome: "answered", transcript: [], usage: { stt: { model: "deepgram/nova-3", seconds: 60 } } });
  await finish();
  await finish();
  const events = ctx.db.rows.aiCostEvents;
  expect(events).toHaveLength(3);
  expect(events.map((e) => [e.provider, e.status, e.costStatus, e.unit])).toEqual([
    ["telnyx", "completed", "estimated", "seconds"],
    ["livekit", "completed", "estimated", "seconds"],
    ["livekit-inference", "completed", "estimated", "seconds"],
  ]);
  expect(events[0]).toMatchObject({ organizationId: "organizations:team", userId: "users:owner", siteKey: "mates.phone.line", costMicros: 3200, subjectType: "mate", subjectId: "mates:ivy", correlationId: room });
});

test("a call on a Plivo number bills Plivo's minutes, and the agent is told to call out through Plivo", async () => {
  const ctx = context();
  Object.assign(await ctx.db.get("matePhoneNumbers:ivy"), { carrier: "plivo", carrierNumberId: "14155550100" });
  expect(await resolveForAgent._handler(ctx, { secret: "glue", dialled: MATE_NUMBER, caller: "+12125550199" })).toMatchObject({ carrier: "plivo" });
  const room = "phone-_+12125550199_plivo";
  await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+12125550199", role: "guest", livekitRoom: room });
  await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: room, seconds: 60, outcome: "answered", transcript: [], usage: {} });
  expect(ctx.db.rows.aiCostEvents[0]).toMatchObject({ provider: "plivo", costMicros: 2800, idempotencyKey: `phone:${room}:plivo` });
});

test("a call the carrier sent straight to OpenAI bills no LiveKit", async () => {
  const ctx = context();
  const room = "openai-sip:live_1";
  await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+16505550123", role: "guest", livekitRoom: room });
  await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: room, seconds: 60, outcome: "answered", role: "owner", transcript: [], usage: { live: { model: "gpt-live-1.2", seconds: 60 } } });
  const events = ctx.db.rows.aiCostEvents;
  expect(events.map((e) => [e.provider, e.siteKey, e.costMicros])).toEqual([
    ["telnyx", "mates.phone.line", 7_200],
    ["openai", "mates.phone.model", 50_000],
  ]);
  expect(events[1]).toMatchObject({ model: "gpt-live-1.2", status: "completed" });
});

// What Telnyx charges, as its records say it: [direction, route, seconds, what it charged].
const CHARGED = [
  ["inbound", "openai", 37, 6_600], // 60 s of trunk, 60 s of Voice API, and 42 s of it on the leg to OpenAI
  ["outbound", "openai", 22, 5_000],
  ["outbound", "openai", 33, 5_000],
  ["inbound", "livekit", 3, 3_200],
  ["inbound", "livekit", 61, 6_400],
  ["inbound", "livekit", 246, 16_000],
  ["outbound", "livekit", 72, 10_000],
  ["outbound", "livekit", 160, 15_000],
];

async function closed(ctx, { direction, route, seconds, usage = {}, ...rest }) {
  const room = `${route === "openai" ? "openai-sip:" : "phone-"}${direction}_${seconds}`;
  await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction, otherParty: "+12125550199", role: "guest", livekitRoom: room });
  await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: room, seconds, outcome: "answered", transcript: [{ speaker: "mate", text: "Hello.", at: 0 }], usage, ...rest });
  const events = ctx.db.rows.aiCostEvents ?? [];
  const sum = (rows) => rows.reduce((total, e) => total + e.costMicros, 0);
  return { line: sum(events.filter((e) => e.siteKey === "mates.phone.line" && e.provider !== "livekit")), paid: sum(events.filter((e) => e.organizationId)), all: sum(events), events };
}

test("the ledger holds what Telnyx charged", async () => {
  for (const [direction, route, seconds, charged] of CHARGED) {
    const usage = route === "openai" ? { live: { model: "gpt-live-1.2", seconds } } : {};
    const call = await closed(context(), { direction, route, seconds, usage });
    expect([direction, route, seconds, call.line]).toEqual([direction, route, seconds, charged]);
    // Nothing is added to what the providers charged.
    expect(call.paid).toBe(call.all);
    expect(call.events.every((e) => Number.isInteger(e.costMicros) && e.costMicros >= 0)).toBe(true);
  }
});

test("ringing nobody answered costs no carrier minute; Plivo's minutes are whole too", async () => {
  expect((await closed(context(), { direction: "outbound", route: "livekit", seconds: 40, outcome: "missed", transcript: [] })).line).toBe(0);
  expect((await closed(context(), { direction: "outbound", route: "openai", seconds: 0, outcome: "missed", transcript: [] })).all).toBe(0);
  const usd = (direction, seconds) => callCostRows({ direction, seconds, carrier: "plivo", openaiSip: true }, {})[0].costUsd;
  expect(usd("inbound", 42)).toBeCloseTo(0.0028, 9);
  expect(usd("outbound", 61)).toBeCloseTo(0.0092, 9);
});

test("a member who leaves takes no phone line with them", async () => {
  const ctx = context();
  ctx.db.rows.matePhoneNumbers.push({ _id: "matePhoneNumbers:old", organizationId: "organizations:team", ownerId: "users:owner", mateId: "mates:ivy", status: "released", phoneNumber: "+14155550111", enabledAt: 0 });
  await releaseLinesForOwner(ctx, "organizations:team", "users:owner");
  expect(ctx.scheduled.map((s) => s.args)).toEqual([{ numberId: "matePhoneNumbers:ivy" }]);
});

test("a call the agent never finished closes as dropped and still bills its minutes", async () => {
  const ctx = context();
  const room = "phone-_+12125550199_stale";
  const id = await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+12125550199", role: "guest", livekitRoom: room });
  // Starting a call books its own closing.
  expect(ctx.scheduled.map((s) => s.args)).toEqual([{ callId: id }]);
  (await ctx.db.get(id)).startedAt = Date.now() - 90_000;
  await closeStaleCall._handler(ctx, { callId: id });
  expect(await ctx.db.get(id)).toMatchObject({ outcome: "dropped", seconds: 90 });
  expect(ctx.db.rows.aiCostEvents.map((e) => e.provider)).toEqual(["telnyx", "livekit"]);
  // The agent's own finish, arriving later, changes nothing.
  await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: room, seconds: 95, outcome: "answered", transcript: [], usage: {} });
  expect((await ctx.db.get(id)).outcome).toBe("dropped");
});

// --- Telling the mate a call happened ---

import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";

const GUEST_ROOM = "phone-_+12125550199_msg";

async function finishedGuestCall(ctx) {
  const id = await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+12125550199", role: "guest", livekitRoom: GUEST_ROOM });
  ctx.scheduled.length = 0;
  const closed = await finishCallForAgent._handler(ctx, {
    secret: "glue",
    livekitRoom: GUEST_ROOM,
    seconds: 80,
    outcome: "message",
    summary: "Vera (623-555-0120): weekend plans.",
    message: { callerName: "Vera", reachAt: "623-555-0120", text: "Wants to talk about Ada's weekend plans." },
    transcript: [{ speaker: "caller", text: "This is Vera.", at: 1 }],
    usage: {},
  });
  return { id, closed };
}

test("a finished call hands back the mate's report and books one backstop delivery", async () => {
  const ctx = context();
  const { id, closed } = await finishedGuestCall(ctx);
  expect(closed.mateId).toBe("mates:ivy");
  expect(closed.report).toMatchObject({ idempotencyKey: `phone:${GUEST_ROOM}`, type: "phone.call", attributes: { direction: "inbound", role: "guest", outcome: "message" } });
  const body = JSON.parse(closed.report.body);
  // The callback number arrives as a field, not inside a sentence.
  expect(body.message).toEqual({ callerName: "Vera", reachAt: "623-555-0120", text: "Wants to talk about Ada's weekend plans." });
  expect(body.transcript).toEqual([{ speaker: "caller", text: "This is Vera." }]);
  expect(await ctx.db.get(id)).toMatchObject({ reportState: "pending", reportAttempts: 0 });
  expect(ctx.scheduled.map((s) => [getFunctionName(s.fn), s.delay, s.args])).toEqual([["mates/phone:deliverReport", REPORT_RETRY_MS[0], { callId: id }]]);
  // The agent finishing twice books nothing more and gets the same report.
  const again = await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: GUEST_ROOM, seconds: 80, outcome: "message", transcript: [], usage: {} });
  expect(again.report).toEqual(closed.report);
  expect(ctx.scheduled).toHaveLength(1);
});

test("a verified call is reported as the owner's call", async () => {
  const ctx = context();
  const room = "phone-owner-verified";
  const id = await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+12125550199", role: "guest", livekitRoom: room });
  const closed = await finishCallForAgent._handler(ctx, { secret: "glue", livekitRoom: room, seconds: 20, outcome: "message", role: "owner", transcript: [{ speaker: "caller", text: "••••", at: 1 }], usage: {} });
  expect((await ctx.db.get(id)).role).toBe("owner");
  expect(closed.report.attributes.role).toBe("owner");
});

test("the agent's own send stands the backstop down", async () => {
  const ctx = context();
  const { id } = await finishedGuestCall(ctx);
  await markReportedForAgent._handler(ctx, { secret: "glue", livekitRoom: GUEST_ROOM });
  expect(await ctx.db.get(id)).toMatchObject({ reportState: "sent" });
  expect(await reportContext._handler(ctx, { callId: id })).toBeNull();
});

test("a report that does not land is retried for a day, then left marked", async () => {
  const ctx = context();
  const { id } = await finishedGuestCall(ctx);
  ctx.scheduled.length = 0;
  await reportFailed._handler(ctx, { callId: id, error: "HTTP 502" });
  expect(await ctx.db.get(id)).toMatchObject({ reportState: "pending", reportAttempts: 1, reportError: "HTTP 502" });
  expect(ctx.scheduled.map((s) => s.delay)).toEqual([REPORT_RETRY_MS[1]]);
  for (let i = 2; i < REPORT_RETRY_MS.length; i++) await reportFailed._handler(ctx, { callId: id, error: "HTTP 502" });
  expect(ctx.scheduled).toHaveLength(REPORT_RETRY_MS.length - 1);
  await reportFailed._handler(ctx, { callId: id, error: "HTTP 502" });
  expect(await ctx.db.get(id)).toMatchObject({ reportState: "failed", reportAttempts: REPORT_RETRY_MS.length });
  expect(ctx.scheduled).toHaveLength(REPORT_RETRY_MS.length - 1);
  // A late success changes nothing on a call given up on.
  await reportDelivered._handler(ctx, { callId: id });
  expect((await ctx.db.get(id)).reportState).toBe("failed");
});

test("a call closed as dropped is reported at once, since no agent will", async () => {
  const ctx = context();
  const id = await startCallForAgent._handler(ctx, { secret: "glue", numberId: "matePhoneNumbers:ivy", direction: "inbound", otherParty: "+12125550199", role: "guest", livekitRoom: "phone-_+12125550199_drop" });
  ctx.scheduled.length = 0;
  await closeStaleCall._handler(ctx, { callId: id });
  expect(await ctx.db.get(id)).toMatchObject({ reportState: "pending" });
  expect(ctx.scheduled.map((s) => [getFunctionName(s.fn), s.delay])).toEqual([["mates/phone:deliverReport", 0]]);
});

test("the backstop posts the same keyed signal to Flue and marks it sent", async () => {
  const ctx = context();
  const { id, closed } = await finishedGuestCall(ctx);
  const handlers = { "mates/phone:reportContext": reportContext, "mates/phone:reportDelivered": reportDelivered, "mates/phone:reportFailed": reportFailed };
  const actionCtx = {
    runQuery: (fn, args) => handlers[getFunctionName(fn)]._handler(ctx, args),
    runMutation: (fn, args) => handlers[getFunctionName(fn)]._handler(ctx, args),
  };
  const posts = [];
  const realFetch = globalThis.fetch;
  process.env.FLUE_MATE_URL = "https://flue.test";
  process.env.FLUE_MATE_TOKEN = "t";
  try {
    globalThis.fetch = async (url, init) => {
      posts.push({ url, init });
      return new Response("bad gateway", { status: 502 });
    };
    await deliverReport._handler(actionCtx, { callId: id });
    expect(await ctx.db.get(id)).toMatchObject({ reportState: "pending", reportAttempts: 1 });
    globalThis.fetch = async (url, init) => {
      posts.push({ url, init });
      return new Response("{}", { status: 200 });
    };
    await deliverReport._handler(actionCtx, { callId: id });
    expect(await ctx.db.get(id)).toMatchObject({ reportState: "sent" });
    // Sent once: a third run finds nothing to do.
    await deliverReport._handler(actionCtx, { callId: id });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.FLUE_MATE_URL;
    delete process.env.FLUE_MATE_TOKEN;
  }
  expect(posts).toHaveLength(2);
  expect(posts[1].url).toBe("https://flue.test/agents/mate/mates:ivy");
  expect(posts[1].init.headers.Authorization).toBe("Bearer t");
  const sent = JSON.parse(posts[1].init.body);
  expect(sent).toMatchObject({ idempotencyKey: closed.report.idempotencyKey, kind: "signal", type: "phone.call", body: closed.report.body });
  expect(sent.initialData).toMatchObject({ mateId: "mates:ivy", name: "Ivy" });
});

test("a mate reads its own line's calls, transcripts only when asked", async () => {
  const ctx = context();
  await finishedGuestCall(ctx);
  ctx.db.rows.matePhoneCalls.push({ _id: "matePhoneCalls:other", mateId: "mates:other", startedAt: Date.now(), direction: "inbound", otherParty: "+1", role: "guest", livekitRoom: "x" });
  const [listed, ...rest] = await callsForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy" });
  expect(rest).toHaveLength(0);
  expect(listed).toMatchObject({ otherParty: "+12125550199", outcome: "message", message: { callerName: "Vera" } });
  expect(listed.transcript).toBeUndefined();
  const [full] = await callsForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy", transcripts: true });
  expect(full.transcript).toEqual([{ speaker: "caller", text: "This is Vera." }]);
});

// --- The mate works the call, then tells someone ---

import { markOwnerSeen, ownerSeenForAgent } from "../apps/web/convex/mates/index.ts";
import { outboundInstructions, ownerInstructions } from "../apps/agents/phone/src/prompt.ts";
import { askForDirectCall, callReportTask } from "../apps/agents/flue/src/channels/phone.ts";

test("the router is shown the work a call report asks for, not its JSON", () => {
  const report = (fields) => JSON.stringify({ direction: "inbound", role: "guest", outcome: "message", transcript: [{ speaker: "caller", text: "Hi" }], ...fields });
  const errand = callReportTask(report({ message: { callerName: "Vera", reachAt: "623", text: "weekend plans" }, owner: { away: true } }));
  expect(errand).toContain("Vera");
  expect(errand).toContain("weekend plans");
  expect(errand).toContain("calendar");
  expect(errand).toContain("ring them");
  expect(callReportTask(report({ owner: { away: false } }))).not.toContain("ring them");
  expect(callReportTask(report({ outcome: "missed", transcript: [] }))).toContain("one line at most");
  expect(callReportTask(report({ transcript: [{ speaker: "mate", text: "Hello?" }] }))).toContain("one line at most");
  expect(callReportTask("not json")).toContain("ended");
});

test("the report says whether the owner was with the mate as the call ended", async () => {
  const ctx = context();
  const seenAt = Date.now() - 5 * 60_000;
  (await ctx.db.get("mates:ivy")).ownerSeenAt = seenAt;
  const { id, closed } = await finishedGuestCall(ctx);
  expect((await ctx.db.get(id)).ownerSeenAt).toBe(seenAt);
  expect(JSON.parse(closed.report.body).owner).toEqual({ lastSeen: new Date(seenAt).toISOString(), away: false });

  const later = context();
  (await later.db.get("mates:ivy")).ownerSeenAt = Date.now() - OWNER_AWAY_AFTER_MS - 60_000;
  expect(JSON.parse((await finishedGuestCall(later)).closed.report.body).owner.away).toBe(true);
  // Never seen is away.
  expect(JSON.parse((await finishedGuestCall(context())).closed.report.body).owner).toEqual({ lastSeen: null, away: true });
});

test("the owner is seen once a minute at most, from the page or a message", async () => {
  const ctx = context();
  await markOwnerSeen._handler(ctx, { mateId: "mates:ivy" });
  const first = (await ctx.db.get("mates:ivy")).ownerSeenAt;
  expect(first).toBeGreaterThan(Date.now() - 1000);
  (await ctx.db.get("mates:ivy")).ownerSeenAt = first - 30_000;
  await ownerSeenForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy" });
  expect((await ctx.db.get("mates:ivy")).ownerSeenAt).toBe(first - 30_000);
  (await ctx.db.get("mates:ivy")).ownerSeenAt = first - 61_000;
  await ownerSeenForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy" });
  expect((await ctx.db.get("mates:ivy")).ownerSeenAt).toBeGreaterThan(first - 1000);
});

test("on its own the mate rings only the owner's verified phone, by day, once an hour", () => {
  const line = { ownerCallerNumber: OWNER_PHONE };
  // 15:00 and 23:30 in New York on a winter day (UTC-5).
  const afternoon = Date.UTC(2026, 0, 15, 20, 0);
  const night = Date.UTC(2026, 0, 16, 4, 30);
  expect(hourIn("America/New_York", afternoon)).toBe(15);
  expect(hourIn("Not/AZone", afternoon)).toBe(20);
  expect(selfRingRefusal(line, OWNER_PHONE, "America/New_York", afternoon)).toBeNull();
  expect(selfRingRefusal(line, "+12125550199", "America/New_York", afternoon)).toContain("only the owner");
  expect(selfRingRefusal({}, OWNER_PHONE, "America/New_York", afternoon)).toContain("only the owner");
  expect(selfRingRefusal(line, OWNER_PHONE, "America/New_York", night)).toContain("night");
  expect(selfRingRefusal({ ...line, selfRingAt: afternoon - 10 * 60_000 }, OWNER_PHONE, "America/New_York", afternoon)).toContain("within the hour");
  expect(selfRingRefusal({ ...line, selfRingAt: afternoon - SELF_RING_EVERY_MS - 1 }, OWNER_PHONE, "America/New_York", afternoon)).toBeNull();
});

test("a ring the mate decided on is counted; one the owner asked for is not held back", async () => {
  const ctx = context();
  await ctx.db.patch("matePhoneNumbers:ivy", { ownerCallerNumber: OWNER_PHONE });
  // A zone where it is daytime now, whenever the test runs.
  const hour = new Date().getUTCHours();
  const offset = 12 - hour;
  const zone = offset === 0 ? "UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
  (await ctx.db.get("mates:ivy")).timezone = zone;
  const prepare = (initiative, to = OWNER_PHONE) => prepareOutboundForAgent._handler(ctx, { secret: "glue", mateId: "mates:ivy", to, initiative });
  expect(await prepare("mine")).toMatchObject({ ok: true, isOwner: true });
  expect((await ctx.db.get("matePhoneNumbers:ivy")).selfRingAt).toBeGreaterThan(Date.now() - 1000);
  expect(await prepare("mine")).toMatchObject({ ok: false, reason: expect.stringContaining("within the hour") });
  expect(await prepare("mine", "+12125550199")).toMatchObject({ ok: false, reason: expect.stringContaining("only the owner") });
  // The owner's own asks are theirs to make, at any hour, as often as they like.
  expect(await prepare("owner")).toMatchObject({ ok: true });
  expect(await prepare("owner", "+12125550199")).toMatchObject({ ok: true });
});

test("ringing the owner, the voice puts what they ask for to the mate", () => {
  const line = { mateName: "Ivy", ownerName: "Ada", instructions: "", timezone: "UTC", hasPin: true };
  const toOwner = outboundInstructions(line, "Vera called about weekend.", "Ask whether to call him back.", true);
  expect(toOwner).toContain("ask_mate");
  expect(toOwner).toContain("check_pin");
  // Ringing someone else carries no way to act.
  expect(outboundInstructions(line, "r", "b", false)).not.toContain("ask_mate");
});

// --- Asking an admin for a number ---

import { cancel as cancelRequest, decline as declineRequest, forMate as requestForMate, insertRequest, orgOverview, requestContext } from "../apps/web/convex/mates/phoneRequests.ts";
import { needsApproval } from "../apps/web/convex/mates/phone.ts";

function orgWith({ approval, role = "member" } = {}) {
  const ctx = context();
  ctx.db.rows.organizations[0].phoneNumberApproval = approval;
  ctx.db.rows.memberships[0].role = role;
  ctx.db.rows.matePhoneNumbers = [];
  ctx.db.rows.matePhoneRequests = [];
  return ctx;
}

test("members buy on their own unless the organization asks for approval, and admins never ask", async () => {
  const org = (ctx) => ctx.db.rows.organizations[0];
  for (const [approval, role, expected] of [
    [undefined, "member", false],
    ["auto", "member", false],
    ["admin", "member", true],
    ["admin", "admin", false],
    ["admin", "owner", false],
  ]) {
    const ctx = orgWith({ approval, role });
    expect(await needsApproval(ctx, org(ctx), "users:owner")).toBe(expected);
  }
});

test("a request waits alone, can be taken back, and a decline reaches the member with its reason", async () => {
  const ctx = orgWith({ approval: "admin" });
  expect(await requestContext._handler(ctx, { mateId: "mates:ivy" })).toMatchObject({ needsApproval: true, pending: false });
  const args = { organizationId: "organizations:team", mateId: "mates:ivy", requesterId: "users:owner", phoneNumber: "(415) 555-0123", areaCode: "415", agreedAt: 1 };
  const id = await insertRequest._handler(ctx, args);
  expect(await ctx.db.get(id)).toMatchObject({ status: "pending", phoneNumber: "+14155550123", agreedAt: 1 });
  // The admins are told.
  expect(ctx.scheduled.at(-1).args).toEqual({ requestId: id, kind: "requested" });
  await expect(insertRequest._handler(ctx, args)).rejects.toThrow("already waiting");
  expect(await requestForMate._handler(ctx, { mateId: "mates:ivy" })).toMatchObject({ status: "pending", phoneNumber: "+14155550123" });

  await cancelRequest._handler(ctx, { requestId: id });
  expect((await ctx.db.get(id)).status).toBe("cancelled");
  expect(await requestForMate._handler(ctx, { mateId: "mates:ivy" })).toBeNull();

  // An admin declines a second one.
  const second = await insertRequest._handler(ctx, args);
  await expect(declineRequest._handler(ctx, { requestId: second, reason: "Not this quarter" })).rejects.toThrow("Not authorized");
  ctx.db.rows.memberships[0].role = "admin";
  await declineRequest._handler(ctx, { requestId: second, reason: "Not this quarter" });
  expect(await requestForMate._handler(ctx, { mateId: "mates:ivy" })).toMatchObject({ status: "declined", declineReason: "Not this quarter" });
  expect(ctx.scheduled.at(-1).args).toEqual({ requestId: second, kind: "declined" });
});

test("only billing admins see the organization's numbers and requests", async () => {
  const member = orgWith({ approval: "admin" });
  expect(await orgOverview._handler(member, { organizationId: "organizations:team" })).toBeNull();
  const admin = orgWith({ approval: "admin", role: "admin" });
  await insertRequest._handler(admin, { organizationId: "organizations:team", mateId: "mates:ivy", requesterId: "users:owner", phoneNumber: "+14155550123", areaCode: "415", agreedAt: 1 });
  const view = await orgOverview._handler(admin, { organizationId: "organizations:team" });
  expect(view).toMatchObject({ approval: "admin", lines: [] });
  expect(view.pending).toEqual([expect.objectContaining({ mateName: "Ivy", requesterName: "Ada Lovelace", phoneNumber: "+14155550123" })]);
});

