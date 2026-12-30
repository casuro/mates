import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { createEngine } from "../apps/desktop/electron/engine.cjs";
import { createPhoneTools } from "../apps/desktop/electron/phone-tools.cjs";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { createTools } from "../apps/desktop/electron/tools.cjs";
import { memoryDisk } from "./desktop-memory-disk.mjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
const disk = memoryDisk();
// A mate on this Mac that calls from its number. Casuro's phone is a stand-in: nothing here rings.
const settle = () => new Promise((r) => setTimeout(r, 15));
const LINE = { phoneNumber: "+14155550100", status: "active", ownerCallerNumber: "+14155550199" };
const ME = { reason: "You asked me to call.", briefing: "Say hello.", initiative: "owner" }, SHOP = { ...ME, to: "+12125550123" };
let dir, s;
beforeEach(() => { dir = disk.folder(); s = setUp(); });
afterEach(async () => { await s.engine.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function setUp() {
  const store = openStore(dir), runs = [], w = { line: LINE, cloud: "c1", signed: true, asked: [], rang: new Set(), ended: [], taken: [], wrong: 0, take: true, here: true };
  const run = (o) => { runs.push(o); return { stop() { o.onEvent({ kind: "done" }); } }; }, each = { run, forget: async () => [] }, browser = { tools: [], remove: async () => {} };
  const phone = {
    get: async () => ({ line: w.line }), recent: async (_id, o) => [{ outcome: "answered", ...o }], finished: async (_id, tell) => { w.tell = tell; return w.ended; }, take: async (_id, key) => { w.taken.push(key); return w.take; },
    async place(id, call) { w.asked.push({ id, ...call }); w.rang.add(call.key); if (w.wrong-- > 0) throw new Error("lost"); return { placed: true, to: call.to ?? LINE.ownerCallerNumber, from: LINE.phoneNumber, note: "" }; },
  };
  let mine = null;
  const engine = createEngine({ store, browser, agents: { claude: each, codex: each }, door: { open: async () => ({ server: {}, close() {} }) }, phone: () => mine });
  mine = createPhoneTools({ engine, store, phone: () => phone, cloudOf: () => w.cloud, onMac: () => w.here, signedIn: () => w.signed, pause: async () => {} });
  const tools = createTools({ engine, store, browser, phone: mine }), id = engine.create({ name: "June", job: "", face: "koala", agent: "codex" });
  const call = async (name, args = {}) => JSON.parse((await tools.call(id, name, args))[0].text);
  const say = async (words) => { engine.send(id, words); await settle(); const o = runs.at(-1); o.onEvent({ kind: "session", id: "s" }); return o; };
  return { store, engine, tools, mine, runs, id, w, call, say, end: async (o) => { o.onEvent({ kind: "done" }); await settle(); }, names: () => tools.list(id).map((t) => t.name).filter((n) => /call/.test(n)) };
}

test("'call me' rings its owner once, however often it is asked for or its answer is lost", async () => {
  const turn = await s.say("Call me");
  expect(turn.system).toContain("A phone number of your own, +14155550100");
  s.w.wrong = 2;
  const said = await Promise.all([s.call("phone_call", ME), s.call("phone_call", { ...ME, to: "(415) 555-0199", briefing: "Say hi." })]);
  expect(said).toMatchObject([{ placed: true }, { placed: true }]);
  expect(await s.call("phone_call", { ...ME, briefing: "Again" })).toMatchObject({ placed: true });
  expect(s.w.rang.size).toBe(1);
  expect(s.w.asked[0]).toEqual({ id: "c1", key: [...s.w.rang][0], ...ME });
  expect(s.engine.needs()).toEqual([]);
  await s.end(turn);
  await s.say("Once more");
  await s.call("phone_call", ME);
  expect(s.w.rang.size).toBe(2);
});

test("an answer that never came keeps the key, also after the tool failed", async () => {
  await s.say("Call me");
  s.w.wrong = 3;
  await expect(s.call("phone_call", ME)).rejects.toThrow("lost");
  expect(await s.call("phone_call", ME)).toMatchObject({ placed: true });
  expect(s.w.rang.size).toBe(1);
});

test("anybody else is called only after a yes, in every mode", async () => {
  s.engine.update(s.id, { approval: "full" });
  const turn = await s.say("Call the shop");
  const no = s.call("phone_call", SHOP);
  await settle();
  expect(s.engine.needs()).toMatchObject([{ kind: "approve", title: "Call +12125550123?" }]);
  s.engine.answer(s.engine.needs()[0].id, { answer: "no" });
  expect(await no).toMatchObject({ placed: false });
  expect(s.w.asked).toEqual([]);
  await s.end(turn);
  await s.say("Yes, do call them");
  const yes = s.call("phone_call", SHOP);
  await settle();
  s.engine.answer(s.engine.needs()[0].id, { answer: "yes" });
  expect(await yes).toMatchObject({ placed: true, to: SHOP.to });
});

test("what came of a call is taken once, for the next turn, and only when this Mac placed it", async () => {
  const turn = await s.say("Call me");
  await s.call("phone_call", ME);
  await s.end(turn);
  const [key] = s.w.rang;
  s.w.ended = [{ key: "other", body: '{"summary":"Not mine"}' }, { key, body: '{"summary":"They want Friday"}' }];
  const next = await s.say("And?");
  expect(next.prompt).toContain("They want Friday");
  expect(next.prompt).not.toContain("Not mine");
  expect(s.w.taken).toEqual([key]);
  await s.end(next);
  expect((await s.say("Thanks")).prompt).not.toContain("They want Friday");
});

test("a call that ends in a quiet chat starts one turn, and none where Mates answers", async () => {
  await s.end((await s.say("Call me"), await s.call("phone_call", ME), s.runs.at(-1)));
  const before = s.runs.length, [key] = s.w.rang;
  s.w.here = false;
  s.w.ended = [{ key, body: '{"summary":"They want Friday"}' }];
  s.w.tell(); await settle();
  expect([s.runs.length, s.w.taken]).toEqual([before, []]);
  s.w.here = true;
  s.w.tell(); s.w.tell(); s.mine.watch(); await settle();
  expect(s.w.taken).toEqual([key]);
  expect(s.runs.length).toBe(before + 1);
  expect(s.runs.at(-1).prompt.split("They want Friday").length).toBe(2);
  await s.end(s.runs.at(-1));
  s.mine.watch(); await settle();
  expect(s.runs.length).toBe(before + 1);
});

test("without a number or a sign-in there are no such tools, and it says where to get one", async () => {
  await s.end(await s.say("Hello"));
  expect(s.names()).toEqual(["phone_call", "recent_calls"]);
  s.w.signed = false;
  expect(s.names()).toEqual([]);
  s.w.signed = true; s.w.line = { ...LINE, status: "releasing" };
  expect((await s.say("Hello")).system).toContain("they can get you one on your Phone tab");
  expect(s.names()).toEqual([]);
});
