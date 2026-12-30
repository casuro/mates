// A live call with a mate in the Mac app (apps/desktop/src/call/call.ts). How a call goes is the web app's and has its own tests
// (voice-call.test.mjs); these are for what the Mac gives it: a mate on the real engine of this Mac, and the way through the person's Casuro sign-in.
import { afterEach, beforeEach, expect, jest, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBackends } from "../apps/desktop/electron/backends.cjs";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { createEngine } from "../apps/desktop/electron/engine.cjs";
import { windowMicrophone } from "../apps/desktop/electron/microphone.cjs";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { startCall } from "../apps/desktop/src/call/call.ts";
import { appOnCall, mateOnCall } from "../apps/desktop/src/call/who.ts";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

setDefaultTimeout(30_000);
beforeEach(() => { jest.useFakeTimers(); });
/** Lets the clock run a step at a time, and what each step began come to rest. */
async function settle(ms = 5) { for (let left = ms; left > 0; left -= 10) { jest.advanceTimersByTime(Math.min(left, 10)); await new Promise((r) => setImmediate(r)); } }
/** The same, for as long as it takes. */
async function comes(check, what = "it") { for (let t = 0; t < 25_000; t += 10) { if (check()) return; await settle(10); } throw new Error(`waited too long for ${what}`); }
const ends = [];
afterEach(async () => { try { for (const f of ends.splice(0).reverse()) await f(); } finally { jest.useRealTimers(); } });

/** A mate on this Mac, and a call with it whose far end is the test. */
async function onMac({ before, start = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-call-")), runs = [], on = { item: new Set(), state: new Set(), cleared: new Set() }, account = { blocked: null };
  const agent = { forget: async () => [], run(o) { const r = { ...o, say: (text) => o.onEvent({ kind: "text", text }), async end(e = {}) { if (!r.over) { r.over = true; o.onEvent({ kind: "done", ...e }); } await settle(); } }; runs.push(r); return { stop: () => void r.end({ stopped: true }) }; } };
  const state = () => ({ mates: engine.mates(), needs: engine.needs(), cloud: { account } }), changed = () => on.state.forEach((f) => f(state()));
  const engine = createEngine({ store: openStore(root), agents: { claude: agent, codex: agent }, door: { open: async () => ({ server: {}, close() {} }) }, browser: { remove: async () => {} },
    on: { state: changed, item: (...a) => on.item.forEach((f) => f(...a)), cleared: (id) => on.cleared.forEach((f) => f(id)) } });
  ends.push(async () => { await engine.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const id = engine.create({ name: "Ada", job: "Chase quotes", face: "koala", agent: "claude" }), hear = (set) => (f) => { set.add(f); return () => set.delete(f); };
  if (before) { engine.send(id, before); await settle(); }
  const c = { id, engine, runs, on, account, out: [], ended: [], lines: [], closed: 0 };
  c.api = { chat: async () => engine.chat(id), state: async () => state(), onItem: hear(on.item), onState: hear(on.state), onCleared: hear(on.cleared), send: async (m, t) => engine.send(m, t), stop: async (m) => engine.stop(m), answer: async (n, a) => engine.answer(n, a), openCall: async (m, offer) => { c.offer = offer; return { sdp: "answer" }; } };
  c.chat = () => engine.chat(id).map((i) => `${i.kind}${i.queued ? " queued" : ""}: ${i.text}`);
  return await talk(c, mateOnCall(id, c.api), start);
}

/** The call itself: "c.fire" is what the voice sends, "c.said" what it was told to say. */
async function talk(c, who, start) {
  const wire = { connect: async (to, answer) => { c.to = to; await answer("offer"); }, send: (d) => void c.out.push(JSON.parse(d)), silence() {}, mute() {}, levels: () => [0, 0, 0], close: () => void c.closed++, reason: (e) => e.message };
  c.call = await startCall({ who, api: c.api, wire, started: () => { c.started = true; }, lines: (l) => { c.lines = l; }, ended: (why) => c.ended.push(why) });
  ends.push(() => c.call.drop());
  c.fire = (e) => c.to.message(JSON.stringify(e));
  let at = 0;
  c.ask = async (words) => { at += 9000; c.fire({ type: "session.input_transcript.delta", delta: words, start_ms: at, end_ms: at + 100 }); c.fire({ type: "session.delegation.created", delegation: { id: `d${at}` } }); await settle(500); };
  c.said = () => c.out.filter((e) => e.type === "session.commentary.append").map((e) => e.content);
  c.hears = (words) => comes(() => c.said().includes(words), words);
  await settle();
  if (start) c.fire({ type: "session.started" });
  return c;
}

test("what is said is the person's message, and the mate's reply is told once it is whole", async () => {
  const c = await onMac();
  expect(c.started).toBe(true);
  expect(c.offer).toMatchObject({ sdp: "offer", instructions: expect.stringContaining("Ada"), opening: expect.not.stringContaining("before this call") });
  await c.ask("Did Hartley pay?");
  expect(c.lines).toEqual([{ who: "you", text: "Did Hartley pay?" }]);
  expect(c.chat()).toEqual(["user: Did Hartley pay?"]);
  await settle(2500);
  expect(c.said()).toEqual([]); // still at it
  c.runs[0].say("**Yes**, on Monday."); await c.runs[0].end();
  await c.hears("Yes, on Monday.");
  await settle(1500);
  expect(c.said()).toHaveLength(1);
});

test("a call has the voice its mate has when it begins, and the usual one without", async () => {
  const c = await onMac({ start: false }); expect(c.offer.voice).toBe("marin");
  c.engine.update(c.id, { voice: "halo" });
  await talk(c, mateOnCall(c.id, c.api), false); expect(c.offer.voice).toBe("halo");
  c.engine.update(c.id, { voice: "nobody" });
  await talk(c, mateOnCall(c.id, c.api), false); expect(c.offer.voice).toBe("marin");
});

test("two at once: the second waits its turn in the chat, and nothing is told until both are done", async () => {
  const c = await onMac();
  await c.ask("Do one"); await c.ask("Do two");
  expect(c.chat()).toEqual(["user: Do one", "user queued: Do two"]);
  c.runs[0].say("did one"); await c.runs[0].end(); await settle(2000);
  expect(c.said()).toEqual([]);
  c.runs[1].say("did two"); await c.runs[1].end();
  await c.hears("did two");
});

test("closing the call leaves the mate at work, and nothing more is followed", async () => {
  const c = await onMac();
  await c.ask("Do one");
  c.call.end(); c.call.end();
  expect(c.ended).toEqual([""]);
  expect(c.out.at(-1).type).toBe("session.close");
  expect([c.on.item.size, c.on.state.size, c.on.cleared.size]).toEqual([0, 0, 0]);
  expect(c.engine.mates()[0].status).toBe("working");
  c.runs[0].say("did one"); await c.runs[0].end();
  expect(c.chat()).toEqual(["user: Do one", "mate: did one"]);
});

test("an approval is told of and stays on the screen: nothing said answers it", async () => {
  const c = await onMac();
  await c.ask("Send the quote");
  let said; void c.engine.ask(c.id, { kind: "approve", title: "Send this email?" }).then((a) => { said = a; });
  await c.hears("I need your yes on the screen: Send this email?");
  await c.ask("Yes, do it");
  expect([said, c.engine.needs().length, c.chat().at(-1)]).toEqual([undefined, 1, "user queued: Yes, do it"]);
  c.engine.answer(c.engine.needs()[0].id, { answer: "yes" }); await settle();
  expect(said.answer).toBe("yes");
  c.runs[0].say("Sent."); await c.runs[0].end(); await settle();
  c.runs[1].say("It is sent."); await c.runs[1].end();
  await c.hears("It is sent.");
});

test("a question of the mate's is asked aloud, and answered by what is said", async () => {
  const c = await onMac();
  await c.ask("Book it");
  let said; void c.engine.ask(c.id, { kind: "question", title: "Which day?" }).then((a) => { said = a; });
  await c.hears("Which day?");
  await c.ask("Tuesday");
  expect(said).toMatchObject({ answer: "yes", text: "Tuesday" });
  c.runs[0].say("Booked."); await c.runs[0].end();
  await c.hears("Booked.");
});

test("work from before the call is known to the voice, and a failure is told as one", async () => {
  const c = await onMac({ before: "early" });
  expect(c.offer.opening).toContain("The person: early");
  expect(c.offer.opening).toContain("working on something they asked for before the call");
  await c.runs[0].end({ error: "The plan is used up." });
  await comes(() => /^Something went wrong with the work: .*used up/.test(c.said()[0]));
});

test("asked to stop, the mate stops; a message that does not go is said", async () => {
  const c = await onMac();
  await c.ask("Do one"); await c.ask("Stop that work");
  await c.hears("The work has stopped.");
  expect(c.chat()).toEqual(["user: Do one", "note: Stopped."]);
  c.api.send = async () => { throw new Error("Out of credits."); };
  await c.ask("More");
  await c.hears("That did not go through: Out of credits.");
});

test("a call that ends by itself says why: the credits, the connection, or that the mate is gone", async () => {
  const out = await onMac(); out.account.blocked = "Out of credits"; out.engine.send(out.id, "x"); await settle();
  out.fire({ type: "session.closed" });
  const lost = await onMac(); lost.to.lost();
  const gone = await onMac(); await gone.engine.remove(gone.id); await settle();
  expect([out.ended, lost.ended, gone.ended]).toEqual([["Out of credits"], ["The connection was lost"], ["This mate is gone"]]);
});

// ---- an app's builder

const ASK = { id: "q1", questions: [{ question: "Which look fits?", options: [{ label: "Warm" }, { label: "Fresh" }, { label: "Plain" }] }, { question: "How many can book?", options: [{ label: "Up to 4" }, { label: "No limit" }] }] };
/** An app and a call with its builder, both as the window hears of them. */
async function onApp({ row = {}, view = {}, items = [], start = true } = {}) {
  const on = { item: new Set(), state: new Set(), cleared: new Set(), app: new Set() }, hear = (set) => (f) => { set.add(f); return () => set.delete(f); };
  const c = { on, out: [], ended: [], lines: [], closed: 0, sent: [], stopped: 0, items: [...items] };
  let app = { id: "a1", name: "Guest list", status: "ready", doing: null, since: null, ...row }, shown = { builder: { name: "Builder", face: "penguin" }, ask: null, kit: null, problem: null, ...view }, n = 0;
  const state = () => ({ mates: [], needs: [], cloud: { account: { blocked: null } }, apps: app ? [app] : [] });
  c.is = (to) => { app = to && { ...app, ...to }; on.state.forEach((f) => f(state())); };
  c.shows = (to) => { shown = { ...shown, ...to }; on.app.forEach((f) => f("a1", shown)); };
  c.says = (kind, text) => { const item = { id: `n${++n}`, at: Date.now(), kind, text }; c.items.push(item); on.item.forEach((f) => f("a1", item)); };
  c.api = { state: async () => state(), onItem: hear(on.item), onState: hear(on.state), onCleared: hear(on.cleared), openCall: async (id, offer) => { c.with = id; c.offer = offer; return { sdp: "answer" }; },
    apps: { chat: async () => [...c.items], get: async () => shown, onApp: hear(on.app), stop: async () => { c.stopped++; c.says("note", "Stopped."); c.is({ status: "ready", doing: null }); },
      send: async (id, text) => { c.sent.push([id, text]); c.says("user", text); c.shows({ ask: null }); c.is({ status: "building", doing: "Thinking" }); } } };
  return await talk(c, appOnCall("a1", c.api), start);
}

test("an app's builder is called through no mate, is told what is said, and tells when there is something to try", async () => {
  const c = await onApp();
  expect(c.with).toBeNull();
  expect(c.offer.instructions).toContain('"Guest list"');
  await c.ask("Add a waiting list");
  expect(c.sent).toEqual([["a1", "Add a waiting list"]]);
  await settle(2000);
  expect(c.said()).toEqual([]); // still at it
  c.says("mate", "It is ready to try."); c.is({ status: "ready", doing: null });
  await c.hears("It is ready to try.");
  await c.ask("Do more"); await c.ask("Stop that work");
  await c.hears("The work has stopped.");
  expect(c.stopped).toBe(1);
});

test("a builder's question is read aloud once while it works on, and what is said next answers it", async () => {
  const c = await onApp({ view: { builder: { name: "Ivy", face: "koala", voice: "vesper" } } }), question = "Which look fits: Warm, Fresh or Plain? How many can book: Up to 4 or No limit?";
  expect(c.offer.instructions).toContain("You are Ivy");
  expect(c.offer.voice).toBe("vesper");
  await c.ask("Make it bookable");
  c.shows({ ask: ASK });
  await c.hears(question);
  await settle(3500); // past its telling, still building
  c.says("mate", "Done with the warm look."); c.is({ status: "waiting", doing: "Waiting for you" });
  await c.hears("Done with the warm look.");
  expect(c.said().filter((w) => w === question)).toHaveLength(1);
  await c.ask("Fresh, and no limit");
  expect(c.sent.at(-1)).toEqual(["a1", "Fresh, and no limit"]);
});

test("a call begun while the builder works knows of it and of its open question, and tells how it ends", async () => {
  const c = await onApp({ row: { status: "building", doing: "Writing the app" }, view: { ask: ASK }, items: [{ id: "u", at: 1, kind: "user", text: "A guest list" }] });
  for (const words of ["The person: A guest list", "Which look fits: Warm", "working on something they asked for before the call"]) expect(c.offer.opening).toContain(words);
  await settle(1500);
  expect(c.said()).toEqual([]);
  c.says("error", "The plan is used up."); c.is({ status: "failed", doing: null });
  await c.hears("Something went wrong with the work: The plan is used up.");
});

test("a call with an app that is removed ends, and nothing more is followed", async () => {
  const c = await onApp(); c.is(null);
  expect(c.ended).toEqual(["This app is gone"]);
  expect(Object.values(c.on).map((s) => s.size)).toEqual([0, 0, 0, 0]);
});

// ---- the main process

const OFFER = { sdp: "offer", voice: "marin", instructions: "Be brief.", opening: "Greet them." };
test("a call opens through the person's Mates sign-in, with the mate it has there or with none, and fails in words for them", async () => {
  jest.useRealTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-call-")), s = standIn();
  const cloud = createCloud({ dir, secrets: { encrypt: (t) => t, decrypt: (t) => t }, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, openLink: (url) => s.opened.push(url) });
  ends.push(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const mac = { has: (id) => id === "mine", state: () => ({ mates: [{ id: "mine", name: "Own" }], needs: [], can: {} }) };
  const { handlers: { openCall } } = createBackends({ mac, cloud, preview: { closeAll() {}, close() {} }, send() {}, changed() {} });
  s.does = (name) => (name.startsWith("mates/voice:") ? { sdp: "answer" } : null);
  cloud.start();
  await expect(openCall("mine", OFFER)).rejects.toThrow();
  const done = cloud.signIn(); await until(() => s.opened.length); cloud.openUrl(s.back()); await done; await until(() => cloud.state().link === "ready");
  expect(await openCall("m1", { ...OFFER, organizationId: "org0" })).toEqual({ sdp: "answer" });
  expect(await openCall("mine", OFFER)).toEqual({ sdp: "answer" });
  expect(await openCall(null, OFFER)).toEqual({ sdp: "answer" }); // an app's builder
  expect(s.called("mates/voice:open")).toEqual([{ mateId: "m1", ...OFFER }]);
  expect(s.called("mates/voice:openForMac")).toEqual([{ organizationId: "org1", ...OFFER }, { organizationId: "org1", ...OFFER }]);
  await expect(openCall("nobody", OFFER)).rejects.toThrow("There is no such mate.");
  s.does = () => { throw Object.assign(new Error("x"), { data: "Out of credits. Credits are managed under Settings > Billing." }); };
  await expect(openCall("mine", OFFER)).rejects.toThrow("Out of credits. Credits are managed under Settings > Billing.");
  s.does = () => { throw new Error("[CONVEX] internals"); };
  await expect(openCall("mine", OFFER)).rejects.toThrow("The call could not start. Try again.");
});

test("a server with no key for calls says so before one is tried, and a key given to it later is known at once", async () => {
  jest.useRealTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-call-")), s = standIn(), why = "Voice calls need an OpenAI key on your server.";
  s.db["mates/index:callsOff"] = why;
  const cloud = createCloud({ dir, secrets: { encrypt: (t) => t, decrypt: (t) => t }, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, openLink: (url) => s.opened.push(url) });
  ends.push(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  cloud.start();
  const done = cloud.signIn(); await until(() => s.opened.length); cloud.openUrl(s.back()); await done; await until(() => cloud.state().link === "ready");
  await until(() => cloud.state().account.callsOff);
  expect(cloud.state().account).toMatchObject({ callsOff: why, blocked: null });
  s.set("mates/index:callsOff", null);
  await until(() => !cloud.state().account.callsOff);
});

test("the microphone is for the window's own page, and for sound alone", async () => {
  const web = {}, win = { webContents: web, isDestroyed: () => false }, asked = [];
  const answer = (yes = true) => { const h = windowMicrophone({ window: () => win, ask: async () => (asked.push(1), yes) }); return (...a) => new Promise((r) => h(a[0], a[1], r, a[2])); };
  const audio = { isMainFrame: true, mediaTypes: ["audio"] };
  expect(await answer()(web, "media", audio)).toBe(true);
  expect(await answer(false)(web, "media", audio)).toBe(false);
  asked.length = 0;
  for (const a of [[{}, "media", audio], [web, "media", { ...audio, isMainFrame: false }], [web, "media", { ...audio, mediaTypes: ["audio", "video"] }], [web, "media", { ...audio, mediaTypes: ["video"] }], [web, "media", undefined], [web, "geolocation", audio], [web, "notifications", audio]]) expect(await answer()(...a)).toBe(false);
  expect(asked).toEqual([]);
});
