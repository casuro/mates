import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { createHands } from "../apps/desktop/electron/cloud/hands.cjs";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";
import { quickClock } from "./desktop-quick-clock.mjs";

// What a mate of Mates Cloud does on this Mac: the real cloud place and store, with a server and a browser that are stand-ins.
quickClock();
setDefaultTimeout(30_000);
const secrets = { encrypt: (t) => t, decrypt: (t) => t }, pause = (ms = 15) => new Promise((r) => setTimeout(r, ms));
let dir, s, cloud, store, browser, sides, hosts, told;

/** A browser whose steps stay under way until they are let go: `slow` holds them. */
function fakeBrowser() {
  const b = {
    did: [], slow: false, going: [], removed: [], shown: [],
    call(id, tool, args, signal) {
      const step = { id, tool, args, signal };
      b.did.push(step);
      if (!b.slow) return Promise.resolve([{ type: "text", text: `${tool} on ${id}` }]);
      return new Promise((done, no) => { step.done = (text) => done([{ type: "text", text }]); signal.addEventListener("abort", () => no(new Error("Stopped."))); b.going.push(step); });
    },
    show: (id, rect) => b.shown.push([id, rect]), go: async () => {}, remove: async (id) => { b.removed.push(id); },
  };
  return b;
}
async function open() {
  cloud = createCloud({ dir: path.join(dir, "cloud"), secrets, server: SERVER, clients: s.clients, fetch: s.fetch, openLink: (u) => s.opened.push(u), notify: (n) => told.push(n), drawEvery: 10,
    mac: { side: (id) => sides[id] ?? null, host: (id) => hosts[id] ?? "dynamic", files: store.files, remember: (id, item) => told.push([id, item]), browser, page: () => ({ url: "here" }), guests: store.guests, openFolder: async (d) => { told.push(d); } } });
  cloud.start();
  const done = cloud.signIn();
  await until(() => s.opened.length);
  cloud.openUrl(s.back());
  await done;
  await until(() => cloud.state().link === "ready" && cloud.state().mates.length === 2);
  if (s.hands) await until(() => cloud.hands.leaves("m1"), "the list of steps"); else await pause();
}
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-hands-")); store = openStore(path.join(dir, "mac")); s = standIn(); browser = fakeBrowser(); sides = {}; hosts = {}; told = []; });
afterEach(async () => { await cloud?.close(); cloud = null; fs.rmSync(dir, { recursive: true, force: true }); });

const step = (mateId, op, args) => s.step(cloud.hands.id, mateId, op, args), over = (c) => until(() => c.status === "done", "the answer");
const row = (id) => cloud.state().mates.find((m) => m.id === id);

test("a step is taken, done in the mate's own browser and answered", async () => {
  await open();
  const c = step("m1", "open", { url: "shop.test" });
  await over(c);
  expect(c).toMatchObject({ ok: true, result: "open on m1" });
  expect(browser.did.map(({ id, tool, args }) => [id, tool, args])).toEqual([["m1", "open", { url: "shop.test", why: undefined }]]);
  expect(row("m1").can).toMatchObject({ browser: true, computer: false, files: true });
  expect(row("m2").can).toEqual({});
});

test("the steps are said in the browser's own words", async () => {
  await open();
  for (const [op, args] of [["snapshot", {}], ["type", { ref: "e1", text: "hi", submit: true }], ["type", { ref: "e1", text: "hi", submit: false }], ["scroll", { direction: "up" }], ["wait", { ms: 3000 }], ["back", {}]]) await over(step("m1", op, args));
  expect(browser.did.map(({ tool, args }) => [tool, JSON.parse(JSON.stringify(args))])).toEqual([["look", {}], ["type", { ref: "e1", text: "hi", replace: true }], ["press", { ref: "e1", key: "Enter" }], ["type", { ref: "e1", text: "hi", replace: true }], ["scroll", { to: "up" }], ["wait", { seconds: 3 }], ["back", {}]]);
  const tabs = step("m1", "tabs"), none = step("m1", "screenshot");
  await over(tabs); await over(none);
  expect(tabs.result).toBe("There is one tab, this one.\nlook on m1");
  expect(none).toMatchObject({ ok: false, result: "This cannot be done on this Mac." });
});

test("its files are in its folder on this Mac, and what does not work is said", async () => {
  await open();
  const [empty, made, all, read, missing] = [["list_files"], ["write_file", { name: "a.md", text: "x".repeat(199_000) }], ["list_files"], ["read_file", { name: "a.md" }], ["read_file", { name: "b.md" }]].map(([op, args]) => step("m1", op, args));
  await over(missing);
  expect([empty.result, made.result, all.result]).toEqual(["Your folder is empty.", "Saved a.md.", expect.stringContaining("a.md")]);
  expect(read.result).toHaveLength(199_000);
  expect(missing.ok).toBe(false);
  fs.writeFileSync(path.join(store.guests.files("m1"), "p.png"), Buffer.from([1]));
  const picture = step("m1", "read_file", { name: "p.png" });
  await over(picture);
  expect(picture.result).toContain("is a picture");
  await cloud.openFiles("m1");
  expect(told).toContain(store.guests.files("m1"));
  expect(browser.did).toEqual([]);
  expect(row("m1").can).toEqual({ files: true, known: true }); // no page of it is open here
});

test("an answer is never longer than the server takes", async () => {
  await open();
  browser.slow = true;
  const c = step("m1", "snapshot");
  (await until(() => browser.going[0])).done("y".repeat(300_000));
  await over(c);
  expect(c.result).toHaveLength(200_000);
  expect(c.result).toEndWith("[cut here: it is longer]");
});

test("steps of one mate do not overlap, and two mates do not wait for each other", async () => {
  await open();
  browser.slow = true;
  const [a, b, other] = [step("m1", "back"), step("m1", "snapshot"), step("m2", "snapshot")];
  await until(() => browser.going.length === 2);
  await pause();
  expect(browser.going.map((g) => g.id)).toEqual(["m1", "m2"]);
  expect([a, b, other].map((c) => c.status)).toEqual(["taken", "taken", "taken"]); // also the one that waits: the server would go elsewhere
  browser.going[0].done("one");
  await until(() => browser.going.length === 3);
  browser.going[2].done("two");
  await over(b);
  expect([a.result, b.result, other.status]).toEqual(["one", "two", "taken"]);
});

test("one that was given up on is not done", async () => {
  await open();
  const c = s.step("another app", "m1", "back");
  c.macId = cloud.hands.id;
  const take = s.steps.find;
  s.steps.find = function (...a) { c.status = "gone"; s.steps.find = take; return take.apply(this, a); }; // in the instant it is taken
  s.tell("mates/macCalls:waiting");
  await until(() => s.called("mates/macCalls:take").length);
  await pause();
  expect(browser.did).toEqual([]);
  expect(s.called("mates/macCalls:finish")).toEqual([]);
});

test("one that waits behind another and is given up on is not done", async () => {
  await open();
  browser.slow = true;
  const first = step("m1", "back"), second = step("m1", "back");
  await until(() => second.status === "taken" && browser.going.length);
  s.giveUp(second);
  await until(() => second.status === "gone"); // the server was told that it stopped
  browser.going[0].done("ok");
  await over(first);
  await pause();
  expect(browser.did).toHaveLength(1);
});

for (const [how, act] of [["the server's end of it", (c) => s.giveUp(c)], ["a stop", () => cloud.stop("m1")], ["signing out", () => cloud.signOut()], ["sleep", () => cloud.suspend()], ["quitting", () => cloud.close()], ["removing the mate", () => cloud.remove("m1")]])
  test(`${how} ends a step under way`, async () => {
    await open();
    s.does = (name) => { if (name === "mates/index:remove") s.set("mates/index:list", s.db["mates/index:list"].filter((m) => m._id !== "m1")); };
    browser.slow = true;
    const c = step("m1", "click", { ref: "e1" }), { signal } = await until(() => browser.going[0]);
    void act(c);
    await until(() => signal.aborted);
    await pause();
    expect(s.called("mates/macCalls:finish")).toEqual([]);
    await cloud.close();
  });

test("signs of life go on while it works, and without them it stops before the server goes elsewhere", async () => {
  const calls = [], b = fakeBrowser();
  let reach = true;
  b.slow = true;
  const guests = store.guests, hands = createHands({ beat: 5, lost: 60, mate: () => ({ name: "Mia" }), org: () => "org1", busy: () => true, mutate: async (name) => { calls.push(name); if (!reach) throw new Error("out of reach"); return true; },
    mac: { side: () => null, host: () => "dynamic", browser: b, guests } });
  hands.heard([{ id: "c1", mateId: "m1", op: "back", args: "{}", status: "waiting" }]);
  await until(() => calls.filter((c) => c === "beat").length > 14); // longer than it may be silent
  expect(b.going[0].signal.aborted).toBe(false);
  expect(hands.isHere("m1")).toBe(true);
  reach = false;
  await until(() => b.going[0].signal.aborted);
  expect(hands.isHere("m1")).toBe(false);
  expect(calls).not.toContain("finish");
});

test("a message says which app it is from, unless its mate may only run in the cloud", async () => {
  hosts.m2 = "cloud";
  await open();
  await cloud.send("m1", "look at https://shop.test"); await cloud.send("m2", "look at https://shop.test");
  await until(() => s.chat.of("m1").sends.length && s.chat.of("m2").sends.length);
  expect(s.chat.of("m1").sends[0].mac).toEqual({ id: cloud.hands.id });
  expect("mac" in s.chat.of("m2").sends[0]).toBe(false);
  expect(store.guests.read("m1").known).toEqual([{ site: "shop.test" }]); // named by its owner
  expect(store.guests.has("m2")).toBe(false);
});

test("the panel stays on the browser here from message to message, until the mate may not work here or the server ends a step", async () => {
  await open();
  await over(step("m1", "open", { url: "shop.test" })); await over(step("m2", "open", { url: "shop.test" }));
  hosts.m1 = "cloud";
  await cloud.send("m1", "one"); await cloud.send("m2", "two");
  expect([row("m1").can.browser, row("m2").can.browser]).toEqual([undefined, true]);
  browser.slow = true;
  const c = step("m2", "back");
  await until(() => browser.going.length);
  s.giveUp(c);
  await until(() => !row("m2").can.browser);
});

test("a server without such a list: everything as before", async () => {
  s.hands = false;
  await open();
  await cloud.send("m1", "look at https://shop.test");
  await until(() => s.chat.of("m1").sends.length);
  expect("mac" in s.chat.of("m1").sends[0]).toBe(false);
  expect(cloud.state()).toMatchObject({ link: "ready", needs: [] });
  expect(told).toEqual([]);
  expect(store.guests.list()).toEqual([]);
});

test("a mate with a side on this Mac has one browser and one folder", async () => {
  const mac = store.createMate({ name: "Mia" });
  sides.m1 = mac.id;
  await open();
  await over(step("m1", "write_file", { name: "a.md", text: "x" }));
  await over(step("m1", "open", { url: "shop.test" }));
  expect(browser.did[0].id).toBe(mac.id);
  expect(fs.readdirSync(store.files(mac.id))).toEqual(["a.md"]);
  expect(store.guests.list()).toEqual([]);
});

test("what it had goes along when it gets a side on this Mac", async () => {
  await open();
  await over(step("m1", "write_file", { name: "a.md", text: "x" }));
  cloud.hands.remember("m1", { site: "shop.test" });
  const mac = store.createMate({ name: "Mia" });
  cloud.hands.moveIn("m1", mac.id);
  expect(fs.readdirSync(store.files(mac.id))).toEqual(["a.md"]);
  expect(store.mate(mac.id).known).toEqual([{ site: "shop.test" }]);
  expect([store.guests.list(), browser.removed]).toEqual([[], ["m1"]]);
});

test("the owner is asked once, here, and the answer goes to the browser", async () => {
  await open();
  browser.slow = true;
  const c = step("m1", "click", { ref: "e1" }), { signal } = await until(() => browser.going[0]);
  expect(cloud.hands.ask(new AbortController().signal, { title: "x" })).toBe(null); // a mate of this Mac asks in its own place
  const reply = cloud.hands.ask(signal, { kind: "send", title: "Send it?", site: "shop.test" });
  const { needs } = cloud.state();
  expect(needs).toMatchObject([{ mateId: "m1", title: "Send it?", site: "shop.test" }]);
  expect(row("m1")).toMatchObject({ status: "waiting", doing: "Waiting for you" });
  expect(told).toEqual([{ kind: "needs", mateId: "m1", title: "Mia needs you", body: "Send it?" }]);
  await cloud.answer(needs[0].id, { answer: "yes" });
  expect(await reply).toMatchObject({ answer: "yes" });
  const again = cloud.hands.ask(signal, { kind: "send", title: "Send it?" });
  s.giveUp(c); // over while it asks
  expect(await again).toEqual({ answer: "no" });
  expect(cloud.state().needs).toEqual([]);
});

test("its owner's approval mode holds here, and what they allowed can be taken back", async () => {
  s.db["mates/index:list"][0].approval = "full";
  await open();
  expect([cloud.hands.approval("m1"), cloud.hands.approval("m2")]).toEqual(["full", "ask"]);
  cloud.hands.remember("m1", { site: "shop.test" });
  expect(await cloud.known("m1")).toEqual([{ site: "shop.test" }]);
  await cloud.forget("m1", { site: "shop.test" });
  expect(await cloud.known("m1")).toEqual([]);
});

test("a mate that was removed elsewhere leaves nothing open here", async () => {
  await open();
  await over(step("m1", "write_file", { name: "a.md", text: "x" }));
  s.set("mates/index:list", s.db["mates/index:list"].slice(1));
  await until(() => store.guests.list().length === 0);
  expect(browser.removed).toEqual(["m1"]);
  expect(fs.readdirSync(path.join(dir, "mac", "removed"))).toHaveLength(1); // put aside, not erased
});

test("the panel goes back to the cloud once the mate works there", async () => {
  s.chat.user("m1", "Before", "old"); s.chat.end("m1", "old");
  await open();
  await cloud.chat("m1");
  await over(step("m1", "open", { url: "shop.test" }));
  await cloud.browser.show("m1", { x: 0 });
  expect(browser.shown).toEqual([["m1", { x: 0 }]]);
  const late = s.step("another app", "m1", "back");
  late.macId = cloud.hands.id; late.status = "waiting";
  const { find } = s.steps;
  s.steps.find = function (...a) { late.status = "gone"; s.steps.find = find; return find.apply(this, a); };
  s.tell("mates/macCalls:waiting");
  await until(() => !row("m1").can.browser);
  await over(step("m1", "snapshot"));
  expect(row("m1").can.browser).toBe(true);
  // A message from the web, whose answer uses the browser there.
  s.chat.user("m1", "from the phone", "sub-web");
  s.chat.add("m1", { type: "message-appended", message: { id: "a-web", role: "assistant", purpose: "assistant", display: "visible", submissionId: "sub-web", timestamp: new Date().toISOString(), parts: [{ type: "dynamic-tool", toolName: "browser_open", toolCallId: "t1", state: "input-available", input: {} }] } });
  await until(() => !row("m1").can.browser);
});
