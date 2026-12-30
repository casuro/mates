import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import * as glue from "../apps/agents/flue/src/glue.ts";
import { macComputer } from "../apps/agents/flue/src/mac-computer.ts";
import { createHands } from "../apps/desktop/electron/cloud/hands.cjs";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { backend } from "./micro-apps-db.mjs";

// Both halves of a mate working on its owner's Mac, joined: what the Flue host asks for (apps/agents/flue src/mac-computer.ts), the list between
// them (convex/mates/macCalls.ts, in memory) and the desktop app that does it (electron/cloud/hands.cjs), with a real folder. Only the two
// browsers are stand-ins.

const MATE = "k57mate", TIMES = { take: 150, silent: 300, poll: 5, takenPoll: 5 }, PAGE = "page: Inbox\nr1 button";
const until = async (check) => { for (const end = Date.now() + 5000; Date.now() < end;) { if (check()) return; await new Promise((r) => setTimeout(r, 3)); } throw new Error("waited too long"); };
const spies = [], realNow = Date.now, realSecret = process.env.FLUE_AGENT_SECRET;
let w, root, store, app, ahead = 0;
/** The clock runs fast until `said` is there. */
const soon = (said) => { const clock = setInterval(() => { ahead += 30; }, 3); return said.finally(() => clearInterval(clock)); };

beforeAll(() => {
  process.env.FLUE_AGENT_SECRET = "glue";
  const run = (kind) => (fn, args) => w.ctx[kind](getFunctionName(fn).replace(/^mates\.macCalls/, "mates/macCalls"), args);
  spies.push(spyOn(Date, "now").mockImplementation(() => realNow() + ahead), spyOn(glue, "convexClient").mockImplementation(() => ({ query: run("runQuery"), mutation: run("runMutation") })), spyOn(glue, "glueSecret").mockReturnValue("glue"), spyOn(console, "log").mockImplementation(() => {}));
});
afterAll(() => { for (const spy of spies) spy.mockRestore(); if (realSecret === undefined) delete process.env.FLUE_AGENT_SECRET; else process.env.FLUE_AGENT_SECRET = realSecret; });
beforeEach(() => {
  w = backend();
  const org = w.add("organizations", { name: "Acme" }), user = w.add("users", { clerkId: "owner", email: "o@acme.test" });
  w.add("memberships", { orgId: org._id, userId: user._id, status: "active" });
  w.add("mates", { _id: MATE, organizationId: org._id, ownerId: user._id, name: "Jack", instructions: "" });
  w.signIn("owner");
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-first-")); store = openStore(root);
  app = open();
});
afterEach(async () => { await app.quit(); fs.rmSync(root, { recursive: true, force: true }); });

/** The running app. `held`: its browser does not come back from a step until that is stopped. */
function open() {
  const a = { did: [], held: false, signal: null };
  const call = async (id, tool, args, signal) => {
    a.did.push([tool, JSON.parse(JSON.stringify(args))]);
    a.signal = signal;
    if (a.held) await new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("Stopped."))));
    return [{ type: "text", text: `${tool} on the Mac` }];
  };
  a.hands = createHands({
    mutate: (name, args) => w.ctx.runMutation(`mates/macCalls:${name}`, args), mate: () => ({ name: "Jack" }), org: () => "org1", busy: () => true, beat: 10, lost: 100,
    mac: { side: () => null, host: () => "dynamic", browser: { call, remove: async () => {} }, guests: store.guests },
  });
  let on = true;
  const loop = (async () => { while (on) { const rows = await w.ctx.runQuery("mates/macCalls:waiting", { macId: a.hands.id }); if (on) a.hands.heard(rows); await new Promise((r) => setTimeout(r, 1)); } })();
  a.quit = () => { on = false; a.hands.leave(); return loop; };
  return a;
}

/** A turn whose message came from this app. `page`: where the mate last saw one. */
function turn(page = "mac") {
  let where = { mac: app.hands.id, page };
  const cloud = [], computer = macComputer(MATE, true, (change) => (where = change(where)), TIMES);
  return { cloud, file: computer.file, where: () => where, step: (op, args = {}, signal) => computer.browse(op, args, signal, async () => (cloud.push(op), PAGE)) };
}

test("a whole turn is done on the Mac, in its browser and its folder", async () => {
  const t = turn();
  for (const [op, args] of [["open", { url: "https://a.test" }], ["snapshot", { part: 2 }], ["click", { ref: "e1" }], ["type", { ref: "e2", text: "hi", submit: true }], ["press", { key: "Escape" }], ["scroll", { direction: "down" }]])
    expect(await t.step(op, args)).toEndWith("on the Mac");
  expect(await t.step("tabs")).toBe("There is one tab, this one.\nlook on the Mac");
  expect(app.did).toEqual([["open", { url: "https://a.test" }], ["look", { part: 2 }], ["click", { ref: "e1" }], ["type", { ref: "e2", text: "hi", replace: true }], ["press", { ref: "e2", key: "Enter" }], ["press", { key: "Escape" }], ["scroll", { to: "down" }], ["look", {}]]);
  expect(await t.file("write_file", { name: "a.md", text: "Chase Dana" })).toBe("Saved a.md.");
  expect(await t.file("read_file", { name: "a.md" })).toBe("Chase Dana");
  expect(fs.readFileSync(path.join(store.guests.files(MATE), "a.md"), "utf8")).toBe("Chase Dana");
  await expect(t.file("read_file", { name: "b.md" })).rejects.toThrow();
  expect(t.cloud).toEqual([]);
  await until(() => !w.rows("mateMacCalls").length); // nothing of it stays on the server
});

test("a step that waits for its owner longer than the Mac may be silent is still the Mac's", async () => {
  app.held = true;
  const t = turn(), said = t.step("click", { ref: "e1" });
  void said.catch(() => {});
  await until(() => app.signal);
  // The clock moves on with each sign of life, and never by as much as the Mac may be silent.
  const row = w.rows("mateMacCalls")[0], began = realNow(), from = Date.now();
  for (let beat; Date.now() - from < TIMES.silent * 2 || realNow() - began < 120;) { await until(() => row.beatAt !== beat); beat = row.beatAt; ahead += 50; }
  await until(() => row.beatAt > from + TIMES.silent * 2);
  expect([app.signal.aborted, t.where().mac]).toEqual([false, app.hands.id]);
});

test("Stop in the middle stops the Mac, and nothing is done in the cloud", async () => {
  app.held = true;
  const stop = new AbortController(), t = turn(), said = t.step("click", { ref: "e1" }, stop.signal).catch((e) => e);
  await until(() => app.signal);
  stop.abort();
  expect(await said).toBeInstanceOf(Error);
  await until(() => app.signal.aborted);
  expect(t.cloud).toEqual([]);
  await until(() => !w.rows("mateMacCalls").length);
});

test("the Mac gone, the rest of the turn is done in the cloud, and the next one is back on the Mac", async () => {
  app.held = true;
  const t = turn(), said = t.step("click", { ref: "e1" });
  await until(() => app.signal);
  await app.quit();
  expect(await soon(said)).toContain("not known whether it was done");
  expect([app.signal.aborted, t.cloud]).toEqual([true, []]); // a click is never done twice
  expect(await t.step("open", { url: "https://a.test" })).toStartWith("page: Inbox");
  app = open();
  await t.step("snapshot");
  expect([t.cloud, app.did]).toEqual([["open", "snapshot"], []]);
  const next = turn("cloud");
  expect(await next.step("open", { url: "https://a.test" })).toStartWith("open on the Mac");
  expect([next.cloud, app.did.length]).toEqual([[], 1]);
});

test("a Mac that is not there at all is not waited for twice", async () => {
  await app.quit();
  const t = turn();
  expect(await soon(t.step("open", { url: "https://a.test" }))).toContain("does not answer");
  await t.step("snapshot");
  expect([t.cloud, t.where().mac, app.did]).toEqual([["open", "snapshot"], null, []]);
});
