import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { createAppTools } from "../apps/desktop/electron/app-tools.cjs";
import { createEngine } from "../apps/desktop/electron/engine.cjs";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { createTools } from "../apps/desktop/electron/tools.cjs";
import { memoryDisk } from "./desktop-memory-disk.mjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
const disk = memoryDisk();
// A mate on this Mac and its owner's apps. The apps are a stand-in: nothing here makes one.
const settle = () => new Promise((r) => setTimeout(r, 15));
let dir, s;
beforeEach(() => { dir = disk.folder(); s = setUp(); });
afterEach(async () => { await s.engine.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function setUp() {
  const store = openStore(dir), runs = [], did = [], all = [{ id: "old", name: "Team list", status: "live", published: true, url: "https://team.test" }], is = { old: { name: "Team list", busy: false } };
  const run = (o) => { runs.push(o); return { stop() { o.onEvent({ kind: "done" }); } }; }, each = { run, forget: async () => [] };
  const browser = { tools: [], remove: async () => {} };
  const apps = {
    there: true, wrong: null, release: { going: true },
    calls: {
      async create(o) { if (apps.wrong) throw new Error(apps.wrong); did.push(o); const id = `app${did.length}`; is[id] = { name: o.name, busy: true }; all.push({ id, name: o.name, status: "building", published: false }); return id; },
      async send(id, text, { unprompted } = {}) { did.push([id, text, ...(unprompted ? ["unprompted"] : [])]); is[id].busy = true; },
    },
    forMates: { here: () => apps.there, list: () => all, standing: (id) => is[id] ?? null, publish: async (id) => { if (apps.wrong) throw new Error(apps.wrong); did.push(["publish", id]); return "r1"; }, release: async () => apps.release,
      run: async (id, on) => { did.push([on ? "start" : "stop", id]); }, details: async (id) => ({ id, missingKeys: ["STRIPE_KEY"] }), logs: async (id) => `error: ${id} fell over` },
  };
  let mine = null;
  const engine = createEngine({ store, browser, agents: { claude: each, codex: each }, door: { open: async () => ({ server: {}, close() {} }) }, apps: () => mine });
  mine = createAppTools({ engine, store, apps: () => apps, hostOf: () => "mac", patience: 60 });
  const tools = createTools({ engine, store, browser, apps: mine }), id = engine.create({ name: "June", job: "", face: "koala", agent: "codex", model: "gpt", effort: "high" });
  const call = async (name, args = {}) => JSON.parse((await tools.call(id, name, args))[0].text);
  const say = async (words) => { engine.send(id, words); await settle(); const o = runs.at(-1); o.onEvent({ kind: "session", id: "s" }); return o; };
  const end = async (o) => { o.onEvent({ kind: "done" }); await settle(); };
  return { store, engine, tools, mine, apps, is, did, runs, id, call, say, end };
}
const ORDERS = { name: "Wholesale orders", brief: "A list of orders from shops, with a status." };

test("a mate builds one app from one wish, on its own plan, and leaves a step with the app", async () => {
  const turn = await s.say("Make me an app for wholesale orders");
  expect(turn.system).toContain("only when they want one");
  const got = await s.call("build_app", ORDERS);
  expect(got).toMatchObject({ app: "app1", name: "Wholesale orders" });
  expect(s.did).toEqual([{ prompt: ORDERS.brief, name: ORDERS.name, mate: s.id, host: "mac", runs: { on: "codex", model: "gpt", effort: "high" } }]);
  // The same call again, at once, or put a little differently in the same turn.
  const again = await Promise.all([s.call("build_app", ORDERS), s.call("build_app", { ...ORDERS, brief: `${ORDERS.brief} Please.` })]);
  expect(again.map((a) => a.app)).toEqual(["app1", "app1"]);
  expect(s.did).toHaveLength(1);
  expect(s.store.chat(s.id).filter((i) => i.app)).toMatchObject([{ kind: "step", text: "Started building Wholesale orders", app: "app1" }]);
  await s.end(turn);
  await s.end(await s.say("And?"));
  expect((await s.call("build_app", ORDERS)).app).toBe("app1"); // a later turn, the same words
  expect(s.did).toHaveLength(1);
});

test("two calls at the same moment make one app, and one that failed can be tried again", async () => {
  await s.say("Make it");
  s.apps.wrong = "No room.";
  await expect(s.call("build_app", ORDERS)).rejects.toThrow("No room.");
  s.apps.wrong = null;
  expect(await Promise.all([s.call("build_app", ORDERS), s.call("build_app", ORDERS)])).toMatchObject([{ app: "app1" }, { app: "app1" }]);
  expect(s.did).toHaveLength(1);
});

test("what came of it starts no turn, and is told once with the next one", async () => {
  const turn = await s.say("Make it");
  await s.call("build_app", ORDERS);
  await s.end(turn);
  s.mine.look();
  expect(s.mine.news(s.id)).toBe("");
  Object.assign(s.is.app1, { busy: false, ask: { questions: [{ question: "Which colours?", options: [{ label: "Warm" }, { label: "Cool" }] }] } });
  s.mine.look();
  await settle();
  expect(s.runs).toHaveLength(1);
  const next = await s.say("How is it going?");
  expect(next.prompt).toContain("Wholesale orders has a question for your owner: Which colours? (Warm, Cool)");
  expect(next.prompt).toStartWith("Background, not a request:");
  await s.call("change_app", { app: "wholesale orders", message: "Warm colours." });
  await s.call("change_app", { app: "app1", message: "Warm colours." });
  expect(s.did.slice(1)).toEqual([["app1", "Warm colours."]]);
  await s.end(next);
  s.is.app1 = { name: "Wholesale orders", busy: false };
  s.mine.look();
  const third = await s.say("And now?");
  expect(third.prompt).toContain("Wholesale orders is ready.");
  expect(third.prompt).not.toContain("Which colours?");
  await s.end(third);
  expect((await s.say("Thanks")).prompt).not.toContain("is ready");
});

test("it sees its owner's apps, names no key's value, and has no tools where there are no apps", async () => {
  expect((await s.call("list_apps")).apps).toMatchObject([{ name: "Team list", url: "https://team.test" }]);
  expect(await s.call("app_details", { app: "Team list" })).toEqual({ id: "old", missingKeys: ["STRIPE_KEY"] });
  expect(await s.call("app_logs", { app: "Team list" })).toEqual({ log: "error: old fell over" });
  await expect(s.call("change_app", { app: "Nothing", message: "Do it" })).rejects.toThrow('They have: "Team list"');
  const names = () => s.tools.list().map((t) => t.name).filter((n) => /app/.test(n));
  expect(names()).toEqual(["list_apps", "app_details", "app_logs", "build_app", "change_app", "publish_app", "stop_app", "start_app"]);
  s.apps.there = false;
  expect(names()).toEqual([]);
});

const LIVE = { going: false, failed: null, version: 2, url: "https://team.test", isPrivate: true };
test("it publishes once for one wish and gives the address, or in words why not", async () => {
  await s.say("Put the team list live");
  s.apps.wrong = "Nothing was published: this update changes what Team list keeps.";
  await expect(s.call("publish_app", { app: "Team list" })).rejects.toThrow("changes what Team list keeps");
  s.apps.wrong = null;
  s.apps.release = LIVE;
  const [one, two] = await Promise.all([s.call("publish_app", { app: "Team list" }), s.call("publish_app", { app: "old" })]);
  expect(one).toMatchObject({ address: "https://team.test", version: 2 });
  expect(one.who).toStartWith("Private");
  expect(two).toEqual(one);
  expect(s.did).toEqual([["publish", "old"]]);
  expect(s.mine.news(s.id)).toBe("");
});

test("a publishing that takes long is told with the next turn, once", async () => {
  const turn = await s.say("Put it live");
  expect((await s.call("publish_app", { app: "old" })).now).toContain("being published");
  await s.end(turn);
  s.apps.release = { ...LIVE, failed: "A key is missing." };
  s.mine.look(); s.mine.look();
  await settle();
  const next = await s.say("And?");
  expect(next.prompt.split("Publishing Team list failed: A key is missing.")).toHaveLength(2);
  await s.end(next);
  expect((await s.say("Thanks")).prompt).not.toContain("A key is missing");
});

test("it stops and starts one, and does none of the three in a turn its owner did not start", async () => {
  const turn = await s.say("Stop the team list, then start it");
  await s.call("stop_app", { app: "Team list" });
  await s.call("start_app", { app: "Team list" });
  expect(s.did).toEqual([["stop", "old"], ["start", "old"]]);
  await s.end(turn);
  s.engine.news(s.id, () => ({ text: "Put the team list live." }));
  await settle();
  for (const name of ["publish_app", "stop_app", "start_app"]) await expect(s.call(name, { app: "old" })).rejects.toThrow("your owner's own message");
  expect(s.did).toHaveLength(2);
});

test("what it asks of an app in a turn its owner did not start is marked as that, so its builder cannot publish it", async () => {
  const turn = await s.say("Hello");
  await s.end(turn);
  s.engine.news(s.id, () => ({ text: "Publish the team list." }));
  await settle();
  await s.call("change_app", { app: "old", message: "Publish it." });
  await s.call("build_app", ORDERS);
  expect(s.did).toMatchObject([["old", "Publish it.", "unprompted"], { name: ORDERS.name, unprompted: true }]);
});
