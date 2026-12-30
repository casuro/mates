import { afterEach, beforeAll, expect, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { follow, open, openForApp, openForMac } from "../apps/web/convex/mates/voice.ts";
import { callsOff, voiceCaller, voiceMemberCaller } from "../apps/web/convex/mates/index.ts";
import { checkVoiceBody } from "../apps/web/convex/lib/mateVoice.ts";

// A voice call with a mate (convex/mates/voice.ts): for its owner only, billed to the
// mate's organization by the seconds OpenAI counts, closed when credits run out or the call has gone on
// too long. OpenAI is a stub; whether the owner can pay is told to the test world.

const realFetch = globalThis.fetch;
beforeAll(() => { process.env.OPENAI_API_KEY = "sk-casuro"; });
afterEach(() => { globalThis.fetch = realFetch; });

const OWNER = { userId: "users:owner", organizationId: "organizations:acme" };
function world({ caller = OWNER, blocked = null } = {}) {
  const started = [], settled = [], booked = [];
  const ctx = {
    runQuery: async (fn) => (getFunctionName(fn).match(/:voice(Member)?Caller$/) ? caller && { ...caller, ...(blocked ? { blocked } : {}) } : blocked),
    runMutation: async (fn, args) => { (getFunctionName(fn).endsWith(":start") ? started : settled).push(args); return null; },
    scheduler: { runAfter: async (_ms, _fn, args) => void booked.push(args) },
  };
  return { ctx, started, settled, booked };
}
const BODY = { sdp: "offer", voice: "marin", instructions: "Be brief.", opening: "Greet them." };
const ask = (w) => open._handler(w.ctx, { mateId: "mates:1", ...BODY });
function openAI(status = 201, body = { session: { id: "live_1" }, transport: { type: "webrtc", sdp: "answer" } }) {
  const calls = [];
  globalThis.fetch = async (url, init) => (calls.push({ url: String(url), init }), new Response(JSON.stringify(body), { status }));
  return calls;
}
function socket({ onClose } = {}) {
  const on = {}, sent = [];
  return { sent, on: (e, f) => { on[e] = f; }, send: (t) => { sent.push(JSON.parse(t).type); onClose?.(on); }, close: () => {}, fire: (e, data) => on[e]?.(data && JSON.stringify(data)) };
}
const CALL = { sessionId: "live_1", organizationId: "organizations:acme", userId: "users:maker", segment: 0, seconds: 0, booked: 0, lost: 0, callKey: "k" };
const usage = (seconds, type = "session.usage.updated") => ({ type, usage: { seconds } });

test("the owner's call is opened with Mates' key and billed to the mate's organization", async () => {
  const w = world(), calls = openAI();
  expect(await ask(w)).toEqual({ sdp: "answer" });
  expect(calls[0].init.headers.Authorization).toBe("Bearer sk-casuro");
  expect(JSON.parse(calls[0].init.body).session).toMatchObject({ model: "gpt-live-1.2", delegation: { type: "client" }, audio: { output: { voice: "marin" } } });
  // Not a mate's own work, so a call alone does not count as the first message mission.
  expect(w.started[0]).toMatchObject({ ...OWNER, siteKey: "mates.voice", unit: "seconds", subjectType: "voiceCall" });
  expect(w.booked[0]).toMatchObject({ sessionId: "live_1", segment: 0, booked: 0 });
});

test("no call for anyone but the owner, or without credits; OpenAI is not asked and nothing is booked", async () => {
  const calls = openAI(), out = world({ blocked: "Out of credits" });
  await expect(ask(world({ caller: null }))).rejects.toThrow("You cannot make a call here");
  await expect(ask(out)).rejects.toThrow(/Out of credits/);
  expect(calls).toHaveLength(0);
  expect(out.started).toHaveLength(0);
});

test("a call with an app's builder is booked as Apps', all the way through", async () => {
  openAI();
  const w = world(), from = (it) => openForApp._handler(it.ctx, { appId: "microApps:1", ...BODY });
  expect(await from(w)).toEqual({ sdp: "answer" });
  expect(w.started[0]).toMatchObject({ ...OWNER, siteKey: "apps.voice", costCategory: "Apps" });
  const s = socket(), done = follow(w.ctx, { ...w.booked[0] }, s, {}, 20);
  s.fire("message", usage(300));
  await done;
  expect(w.started[1]).toMatchObject({ siteKey: "apps.voice", idempotencyKey: expect.stringMatching(/:1$/) });
  await expect(from(world({ caller: null }))).rejects.toThrow("You cannot make a call here");
  await expect(from(world({ blocked: "Out of credits" }))).rejects.toThrow(/Out of credits/);
});

test("a call with a mate on the person's Mac is paid by the organization they name, with every check of the others", async () => {
  const calls = openAI(), w = world(), from = (it) => openForMac._handler(it.ctx, { organizationId: "organizations:acme", ...BODY });
  expect(await from(w)).toEqual({ sdp: "answer" });
  expect(w.started[0]).toMatchObject({ ...OWNER, siteKey: "mates.voice", unit: "seconds" });
  expect(w.booked[0]).toMatchObject({ ...OWNER, sessionId: "live_1", siteKey: "mates.voice" });
  await expect(from(world({ caller: null }))).rejects.toThrow("You cannot make a call here");
  await expect(from(world({ blocked: "Out of credits" }))).rejects.toThrow(/Out of credits/);
  await expect(openForMac._handler(world().ctx, { organizationId: "organizations:acme", ...BODY, sdp: "" })).rejects.toThrow(/could not be opened/);
  expect(calls).toHaveLength(1);
});

test("only an active member may have an organization pay for a call from their Mac", async () => {
  const user = { _id: "users:owner", clerkId: "owner" };
  for (const [subject, status] of [[null, "active"], ["stranger", "active"], ["owner", "invited"], ["owner", null]]) {
    const db = { get: async () => null, query: (table) => {
      const found = () => (table === "users" ? (subject === "owner" ? user : null) : status && { userId: user._id, organizationId: "organizations:acme", status });
      const q = { eq: () => q }, end = { first: async () => found(), unique: async () => found(), collect: async () => [found()].filter(Boolean) };
      return { withIndex: (_n, build) => (build(q), end) };
    } };
    expect(await voiceMemberCaller._handler({ db, auth: { getUserIdentity: async () => (subject ? { subject } : null) } }, { organizationId: "organizations:acme" })).toBeNull();
  }
});

test("someone who does not own the mate, or is not signed in, is nobody to call for", async () => {
  const rows = [
    { _id: "users:owner", clerkId: "owner" }, { _id: "users:other", clerkId: "other" },
    { _id: "mates:1", ownerId: "users:owner", organizationId: "organizations:acme" },
  ];
  for (const subject of ["other", null]) {
    const db = { get: async (id) => rows.find((r) => r._id === id) ?? null, query: () => {
      let id; const q = { eq: (_f, v) => ((id = v), q) }, end = { first: async () => rows.find((r) => r.clerkId === id) ?? null, unique: async () => rows.find((r) => r.clerkId === id) ?? null };
      return { withIndex: (_n, build) => (build(q), end) };
    } };
    expect(await voiceCaller._handler({ db, auth: { getUserIdentity: async () => (subject ? { subject } : null) } }, { mateId: "mates:1" })).toBeNull();
  }
});

test("a mate is called in its own voice, unless the caller names another", async () => {
  const heard = async (own, voice) => {
    const calls = openAI();
    await open._handler(world({ caller: { ...OWNER, ...(own ? { voice: own } : {}) } }).ctx, { mateId: "mates:1", ...BODY, voice });
    return JSON.parse(calls[0].init.body).session.audio.output.voice;
  };
  expect(await heard("willow", undefined)).toBe("willow");
  expect(await heard("willow", "marin")).toBe("willow");
  expect(await heard("willow", "vesper")).toBe("vesper");
  expect(await heard(undefined, undefined)).toBe("marin");
  expect(await heard("gone", "robot")).toBe("marin");
});

test("a call OpenAI refuses costs nothing, and its reason stays on the server", async () => {
  const w = world(), quiet = console.error;
  console.error = () => {};
  openAI(500, { error: { message: "secret detail" } });
  try { await expect(ask(w)).rejects.toThrow("The voice did not answer"); } finally { console.error = quiet; }
  expect(w.settled[0]).toMatchObject({ status: "failed" });
  expect(w.booked).toHaveLength(0);
});

test("a server without a key says what calls need, and nothing is tried or booked", async () => {
  const calls = openAI(), w = world(), signedIn = { auth: { getUserIdentity: async () => ({ subject: "owner" }) } };
  const apiKey = process.env.OPENAI_API_KEY;
  try {
    for (const none of [undefined, "", " "]) {
      if (none === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = none;
      expect(await callsOff._handler(signedIn, {})).toBe("Voice calls need an OpenAI key on your server.");
      await expect(ask(w)).rejects.toMatchObject({ data: "Voice calls need an OpenAI key on your server." });
      await expect(openForMac._handler(w.ctx, { organizationId: "organizations:acme", ...BODY })).rejects.toMatchObject({ data: "Voice calls need an OpenAI key on your server." });
    }
  } finally { process.env.OPENAI_API_KEY = apiKey; }
  expect(calls).toHaveLength(0);
  expect(w.started).toHaveLength(0);
  expect(await callsOff._handler(signedIn, {})).toBeNull();
});

test("a key OpenAI refuses is said to be refused, without OpenAI's words", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const status of [401, 403]) {
      const w = world();
      openAI(status, { error: { message: "Incorrect API key provided: sk-ca***ro" } });
      await expect(ask(w)).rejects.toMatchObject({ data: "OpenAI refused the key on your server." });
      expect(w.settled[0]).toMatchObject({ status: "failed" });
      expect(w.booked).toHaveLength(0);
    }
  } finally { console.error = quiet; }
});

test("a finished call is billed for OpenAI's final seconds, and at least for its opening", async () => {
  for (const [final, billed] of [[120, 120], [3, 15]]) {
    const w = world(), s = socket(), done = follow(w.ctx, { ...CALL, startedAt: Date.now() }, s, {});
    s.fire("open"); s.fire("message", usage(2)); s.fire("message", usage(final, "session.closed"));
    await done;
    expect(w.settled).toHaveLength(1);
    expect(w.settled[0]).toMatchObject({ quantity: billed, costMicros: Math.round((billed / 60) * 50_000), status: "completed" });
    expect(w.booked).toHaveLength(0);
  }
});

test("a long call is booked stretch by stretch, each for the seconds it added", async () => {
  const w = world(), s = socket(), done = follow(w.ctx, { ...CALL, startedAt: Date.now(), segment: 1, seconds: 300, booked: 300 }, s, {}, 20);
  s.fire("open"); s.fire("message", usage(600));
  await done;
  expect(w.settled[0]).toMatchObject({ idempotencyKey: "mate-voice:k:1", quantity: 300 });
  expect(w.started[0].idempotencyKey).toBe("mate-voice:k:2");
  expect(w.booked[0]).toMatchObject({ segment: 2, seconds: 600, booked: 600 });
});

test("a call is closed when credits run out, and when it has gone on too long", async () => {
  for (const [w, startedAt] of [[world({ blocked: "Out of credits" }), Date.now()], [world(), Date.now() - 31 * 60_000]]) {
    const s = socket({ onClose: (on) => on.message(JSON.stringify(usage(320, "session.closed"))) });
    await follow(w.ctx, { ...CALL, startedAt }, s, {}, 20);
    expect(s.sent).toEqual(["session.close"]);
    expect(w.started).toHaveLength(0);
    expect(w.settled[0]).toMatchObject({ quantity: 320 });
    expect(w.booked).toHaveLength(0);
  }
});

test("a lost connection is tried again, then the call is hung up and billed for what was heard", async () => {
  const calls = openAI(200, {}), w = world(), s = socket(), done = follow(w.ctx, { ...CALL, startedAt: Date.now(), seconds: 40 }, s, {});
  s.fire("error");
  await done;
  expect(w.booked[0]).toMatchObject({ segment: 0, seconds: 40, lost: 1 });
  expect(w.settled).toHaveLength(0);
  const last = socket(), end = follow(w.ctx, { ...w.booked[0], lost: 2 }, last, {});
  last.fire("error");
  await end;
  expect(calls[0].url).toEndWith("/live_1/hangup");
  expect(w.settled[0]).toMatchObject({ quantity: 40 });
  expect(w.booked).toHaveLength(1);
});

test("the body is bounded, and an unknown voice is the default one", () => {
  expect(checkVoiceBody({ ...BODY, voice: "robot" }).call.voice).toBe("marin");
  for (const bad of [null, {}, { ...BODY, sdp: "" }, { ...BODY, instructions: "x".repeat(20_000) }]) expect(checkVoiceBody(bad).ok).toBe(false);
});
