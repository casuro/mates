import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { frameOf, isOn, notchOf } from "../apps/desktop/electron/mac-bar.cjs";
import { createMacChoice } from "../apps/desktop/electron/mac-choice.cjs";
import macControl from "../apps/desktop/electron/mac-control.cjs";
import { createMacEngine, trying } from "../apps/desktop/electron/mac-engine.cjs";
import { isGone, load, spawnInside } from "./desktop-inside.mjs";

// Wingmate, with the program stood in for by e2e/stand-in/wingmate, which speaks the same lines. Most tests run its script in this process;
// those about starting, ending and killing it have a real one (`spawn`).
const HELPER = path.resolve(import.meta.dir, "../apps/desktop/e2e/stand-in/wingmate");
const { namesOf } = macControl, script = fs.readFileSync(HELPER, "utf8");
const inside = load(path.resolve(import.meta.dir, "../apps/desktop/electron/mac-control.cjs"), { modules: { "node:child_process": { spawn: spawnInside(() => script) } } }).createMacControl;
const realTimeout = setTimeout; // still the real one under `held`, which holds every clock: `until` counts its tries
const quiet = () => pause(5); // enough for whatever is on its way inside this process
const pause = (ms) => new Promise((r) => realTimeout(r, ms));
const until = async (check, what) => { for (let n = 0; n < 4000; n++) { const v = check(); if (v) return v; await pause(1); } throw new Error(`waited too long for ${what}`); };
// Where a test waits for the app's own times, it holds the app's clock and moves it itself. The stand-in keeps real time, and goes on past a name in its play once told `go`.
const held = () => jest.useFakeTimers();
const later = (ms) => jest.advanceTimersByTime(ms);
const stopped = async () => { const waits = jest.getTimerCount(); await until(() => jest.getTimerCount() < waits, "it to say that it stopped"); }; // right after the press: the wait for that is a timer
const go = (name) => fs.writeFileSync(path.join(dir, name), "");
const WORDS = "Open the calendar";
const heard = [{ is: "heard", text: "Open the", final: false }, { is: "heard", text: WORDS, final: true }], done = (more) => ({ is: "done", ok: true, stopped: false, text: "It is open.", ...more });

const root = fs.mkdtempSync(path.join(os.tmpdir(), "wingmate-")), programs = [];
let dir, control, seen, signedIn, org, opened, open, shut;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(root, "test-"));
  seen = []; signedIn = true; org = "o1"; opened = shut = 0;
  open = async () => ({ baseUrl: "https://ai.test/v1", token: `t${++opened}`, planner: "p", quick: "q", expiresAt: Date.now() + 3_600_000 });
});
afterEach(() => { control?.close(); control = null; jest.useRealTimers(); programs.push(...told("start").map((l) => l.pid)); });
afterAll(async () => { await pause(30); await until(() => programs.every(isGone), "the programs to be gone"); fs.rmSync(root, { recursive: true, force: true }); });

const engineOf = (more) => createMacEngine({ dir: path.join(dir, "program"), built: HELPER, speech: null, models: null, able: true, ...more });
function make({ plays = [], allowed = {}, engine = engineOf(), real = false, ...more } = {}) {
  fs.writeFileSync(path.join(dir, "plays.json"), JSON.stringify(plays));
  fs.writeFileSync(path.join(dir, "allowed.json"), JSON.stringify(allowed));
  control = (real ? macControl.createMacControl : inside)({ engine, dir, here: () => signedIn, payer: () => org, open: (...a) => open(...a), shut: () => { shut++; }, autopilot: () => true, text: () => ({ size: "medium", stay: 10 }), on: (s) => seen.push(s), shows: { done: 20, failed: 20 }, ...more });
  return control;
}
const told = (what) => { try { return fs.readFileSync(path.join(dir, "told.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => !what || l.do === what); } catch { return []; } };
const closed = () => until(() => !control.state().on, "the bar to close");
const closing = () => { for (let ms = 0; control.state().on && ms < 4000; ms += 10) later(10); return closed(); };
const phase = (name) => until(() => control.state()?.phase === name && control.state(), name);
const shown = () => seen.filter((s) => s?.on).map((s) => [s.phase, s.text]);

test("nothing starts before the first press, and that one listens", async () => {
  make({ real: true });
  await pause(50);
  expect(told()).toEqual([]);
  expect(control.state()).toEqual({ on: false });
  control.toggle();
  expect(control.state()).toMatchObject({ on: true, phase: "starting" });
  await phase("listening");
  await until(() => told("talk").length, "talk");
  expect(told().map((l) => l.do)).toEqual(["start", "setup", "talk"]);
  expect(told("start")[0].embedded).toBe("1");
  expect(told("setup")[0]).toMatchObject({ baseUrl: "https://ai.test/v1", token: "t1", planner: "p", quick: "q" });
  expect("expiresAt" in told("setup")[0]).toBe(false);
});

test("what is heard, each step and the result are shown, and then it listens again under a new id, by itself", async () => {
  make({ plays: [[...heard, 15, { is: "step", text: "Opening Calendar" }, 15, done()]] });
  control.toggle();
  await until(() => told("talk").length === 2, "the second talk");
  expect(shown()).toEqual([["starting", ""], ["starting", ""], ["starting", ""], ["listening", ""], ["listening", "Open the"], ["working", WORDS], ["working", "Opening Calendar"], ["done", ""], ["listening", ""]]);
  expect(told("start")).toHaveLength(1);
  const [one, two] = told("talk");
  expect(one.id).not.toBe(two.id);
  expect(told("setup")).toHaveLength(1);
});

const nothing = [{ is: "heard", text: "", final: true }, { is: "level", level: 0 }]; // the level tells the test that it was heard
test("when nothing was said it listens again", async () => {
  held();
  const levels = [];
  make({ level: (l) => levels.push(l), plays: [nothing, [...heard]] });
  control.toggle();
  await until(() => levels.length, "nothing to be said");
  later(300);
  expect((await phase("working")).text).toBe(WORDS);
});

test("one that did not work is said, and the next can follow", async () => {
  make({ plays: [[...heard, done({ ok: false, text: "The calendar did not open." })]] });
  control.toggle();
  expect((await phase("failed")).text).toBe("The calendar did not open.");
  await phase("listening");
});

for (const yes of [true, false]) test(`a question waits in the bar, answered ${yes ? "Yes" : "No"}`, async () => {
  held();
  make({ plays: [[...heard, { is: "ask", ask: "a1", text: "Send the email?" }, done()]] });
  control.answer(true); // nothing is asked
  control.toggle();
  expect((await phase("asking")).text).toBe("Send the email?");
  later(4000);
  expect(control.state().phase).toBe("asking");
  expect(control.working()).toBe(false);
  control.answer(yes);
  await phase("done");
  expect(told("answer")).toMatchObject([{ ask: "a1", yes, id: told("talk")[0].id }]);
});

test("a second press stops it, closes the bar, and leaves the program for the next one", async () => {
  held();
  make({ plays: [[...heard, 5000, done()], [...heard, done()]] });
  control.toggle();
  await phase("working");
  expect(control.working()).toBe(true);
  control.toggle();
  expect(control.state()).toEqual({ on: false });
  await stopped();
  expect(told("stop")).toHaveLength(1);
  later(40);
  expect(control.state()).toEqual({ on: false }); // its late "stopped" opens nothing
  control.toggle();
  await phase("done");
  expect(told("start")).toHaveLength(1);
});

test("Esc twice, which the program sees, closes the bar", async () => {
  make({ plays: [[...heard, 10, done({ ok: false, stopped: true, text: "" })]] });
  control.toggle();
  await phase("working");
  await closed();
});

test("while it is still busy with what was stopped, it is asked again", async () => {
  held();
  const levels = [];
  make({ level: (l) => levels.push(l), plays: [[done({ ok: false, text: "busy" }), { is: "level", level: 0 }], [...heard, 200]] });
  control.toggle();
  await until(() => levels.length, "busy");
  later(300);
  await phase("working");
  expect(shown().some(([, text]) => text === "busy")).toBe(false);
});

test("a program that ends in the middle is said, and the next press starts another", async () => {
  make({ real: true, plays: [[...heard, { is: "exit" }], [...heard, done()]] });
  control.toggle();
  expect((await phase("failed")).text).toContain("stopped unexpectedly");
  control.toggle();
  await phase("done");
  expect(told("start")).toHaveLength(2);
});

test("a program that cannot run at all says why", async () => {
  make({ plays: [[{ is: "failed", text: "The AI could not be reached." }]] });
  control.toggle();
  expect((await phase("failed")).text).toBe("The AI could not be reached.");
  await until(() => told("quit").length, "quit");
});

test("one that does not start, or says nothing, is given up on", async () => {
  make({ engine: engineOf({ built: path.join(dir, "none") }) });
  control = macControl.createMacControl({ engine: { ...engineOf(), program: () => path.join(dir, "none") }, dir, here: () => true, payer: () => org, open, shut() {}, autopilot: () => true, text: () => ({}), on: () => {} });
  control.toggle();
  await phase("failed");
  control.close();
  held();
  make({ engine: { ...engineOf(), program: () => "/bin/cat" }, real: true, start: 60 });
  control.toggle();
  await until(() => { later(10); return control.state().phase === "failed"; }, "failed");
});

test("what macOS has to allow is asked one at a time, and then it goes on", async () => {
  make({ allowed: { microphone: false, screen: false } });
  control.toggle();
  expect(await phase("allow")).toMatchObject({ what: "microphone", text: "Let Mates hear you" });
  await quiet();
  expect(told("allow")).toEqual([]); // macOS is not asked before the button is pressed
  expect(told("setup")).toEqual([]);
  control.allow("anything else");
  control.allow("microphone");
  await until(() => control.state().what === "screen", "the screen");
  control.allow("screen");
  await phase("listening");
  expect(told("allow").map((l) => l.what)).toEqual(["microphone", "screen"]);
});

test("a new token comes before the old one ends, and one that could not be had is not the end", async () => {
  held();
  const real = open;
  open = async () => { const o = await real(); if (opened === 2) throw new Error("no connection"); return { ...o, expiresAt: Date.now() + (opened === 1 ? 5 * 60_000 : 3_600_000) }; };
  make({ plays: [[...heard, 4000]] });
  control.toggle();
  await phase("working");
  later(1000);
  await until(() => opened === 2, "the next token");
  await quiet();
  expect(control.state().phase).toBe("working");
  control.close();
  opened = 2;
  open = async () => ({ ...(await real()), expiresAt: Date.now() + (opened === 3 ? 5 * 60_000 : 3_600_000) });
  make({ plays: [[...heard, 4000]] });
  const before = told("setup").length;
  control.toggle();
  await phase("working");
  later(1000);
  await until(() => told("setup").length === before + 2, "the second setup");
  expect(told("setup").at(-1).token).toBe("t4");
  expect(control.state().phase).toBe("working");
});

test("after a long sleep the token is renewed before it listens", async () => {
  held();
  const real = open;
  open = async () => ({ ...(await real()), ...(opened === 1 ? { expiresAt: Date.now() + 40 } : {}) });
  make({ plays: [[...heard, "end", done()]] });
  control.toggle();
  await phase("working");
  later(60);
  go("end");
  await phase("done");
  later(20);
  await until(() => told("talk").length === 2, "the second talk");
  expect(told().map((l) => l.do)).toEqual(["start", "setup", "talk", "setup", "talk"]);
});

test("a refusal of the server is said in its words", async () => {
  open = async () => { throw new Error("You are out of credits."); };
  make();
  control.toggle();
  expect((await phase("failed")).text).toBe("You are out of credits.");
  expect(shut).toBe(1);
  expect(told("talk")).toEqual([]);
});

test("signed out, or without a program, there is nothing of it", async () => {
  signedIn = false;
  make();
  expect(control.state()).toBe(null);
  control.toggle();
  await quiet();
  expect(told()).toEqual([]);
  signedIn = true;
  control.look(); control.look();
  expect(seen).toEqual([{ on: false }]); // told once
  control.toggle();
  await phase("listening");
  signedIn = false;
  control.look();
  expect(seen.at(-1)).toBe(null);
  await until(() => told("quit").length, "quit");
  signedIn = true;
  expect(engineOf({ built: undefined, file: null, local: [] }).available()).toBe(false);
  expect(engineOf({ able: false }).available()).toBe(false);
  expect(make({ engine: engineOf({ built: undefined, file: null, local: [] }) }).state()).toBe(null);
});

test("a program built on this Mac is found, also while the app is open, and nothing is fetched for it", () => {
  const at = path.join(dir, "built/run"), engine = engineOf({ built: undefined, file: null, local: [path.join(dir, "none"), at], fetch() { throw new Error("asked"); } });
  expect([engine.available(), engine.ready()]).toEqual([false, false]);
  fs.mkdirSync(path.dirname(at)); fs.copyFileSync(HELPER, at);
  expect([engine.available(), engine.ready(), engine.program()]).toEqual([true, true, at]);
  const download = { url: "https://files.test/w.zip", size: 1, sha256: "0".repeat(64), program: "W.app/run" };
  expect(engineOf({ built: undefined, file: download, local: [at] }).program()).not.toBe(at); // a build that names a download uses that
});

test("it is ended a while after the bar was closed, and when the app quits", async () => {
  held();
  make({ real: true, idle: 40 });
  control.toggle();
  await phase("listening");
  control.toggle();
  later(40);
  await until(() => told("quit").length === 1, "quit after a while");
  control.toggle();
  await phase("listening");
  await until(() => told("talk").length === 2, "talk");
  const { pid } = told("start").at(-1);
  control.close();
  await until(() => isGone(pid), "the program to be gone");
  expect(told("stop")).toHaveLength(2);
});

test("what it drew keeps it, also when the bar is closed, until nothing of it is left", async () => {
  held();
  make({ idle: 60, silence: 60, plays: [[...heard, { is: "drawn", count: 1 }, { is: "drawn", count: 0, after: "cleared" }, done()]] });
  control.toggle();
  await phase("done");
  await closing();
  later(200); // idle for longer than that
  await quiet();
  expect(told("quit")).toHaveLength(0);
  go("cleared");
  await until(() => { later(10); return told("quit").length === 1; }, "quit after the last drawing");
});

test("a stop with no job under way leaves the program and what it drew", async () => {
  held();
  const levels = [];
  make({ idle: 40, letGo: 40, level: (l) => levels.push(l), plays: [[{ is: "drawn", count: 1 }, { is: "level", level: 0 }]] });
  fs.writeFileSync(path.join(dir, "deaf"), ""); // it does not even say that it stopped
  control.toggle();
  await until(() => levels.length, "the drawing");
  expect(control.state().phase).toBe("listening");
  control.toggle();
  await until(() => told("stop").length === 1, "stop");
  later(200);
  await quiet();
  expect(told("quit")).toHaveLength(0);
  const { pid } = told("start")[0];
  expect(isGone(pid)).toBe(false);
  control.close(); // the app quits, and it goes too
  await until(() => isGone(pid), "the program to be gone");
});

test("the program itself is fetched by the first press, checked, and takes the place of an older one", async () => {
  const bytes = Buffer.from("a zip of it"), file = { url: "https://files.test/w.zip", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), program: "W.app/run" };
  fs.mkdirSync(path.join(dir, "program", "older"), { recursive: true });
  const known = [];
  let gives = async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); }, asked = 0;
  const engine = engineOf({ built: undefined, file, fetch: (...a) => { asked++; return gives(...a); }, unpack: async (zip, to) => { expect(fs.readFileSync(zip)).toEqual(bytes); fs.mkdirSync(path.join(to, "W.app"), { recursive: true }); fs.copyFileSync(HELPER, path.join(to, "W.app/run")); }, register: async (app) => { known.push([app, fs.existsSync(path.join(app, "run"))]); throw new Error("no"); } });
  make({ engine, real: true });
  expect(control.state()).toEqual({ on: false });
  control.toggle();
  expect((await phase("failed")).text).toBe("Wingmate could not be downloaded: this Mac is offline.");
  gives = async () => new Response("another file");
  control.toggle();
  expect((await phase("failed")).text).toBe("Wingmate could not be downloaded.");
  // Closed in the middle and pressed again at once: only the second goes on.
  gives = (_url, { signal }) => new Promise((_yes, no) => signal.addEventListener("abort", () => no(signal.reason)));
  control.toggle();
  await until(() => asked === 3, "the download");
  control.toggle();
  gives = async () => new Response(bytes);
  control.toggle();
  await phase("listening");
  expect(seen.some((s) => s?.phase === "downloading" && s.progress === 1)).toBe(true);
  expect(fs.readdirSync(path.join(dir, "program"))).toEqual([file.sha256.slice(0, 16)]);
  control.toggle(); control.toggle();
  await phase("listening");
  expect(asked).toBe(4);
  expect(known).toEqual([[path.join(dir, "program", file.sha256.slice(0, 16), "W.app"), true]]); // once, in its place; it works also when macOS did not listen
});

test("the bar hangs from the middle of the upper edge of its display, and is as high as the notch or the menu bar", () => {
  const own = { id: 1, bounds: { x: 0, y: 0, width: 1710, height: 1107 }, workArea: { x: 0, y: 34, width: 1710, height: 1073 } }, other = { id: 3, bounds: { x: -416, y: -1440, width: 2560, height: 1440 }, workArea: { x: -416, y: -1410, width: 2560, height: 1410 } };
  const notches = new Map([[1, { width: 185, height: 33 }]]);
  expect(frameOf(own)).toEqual({ x: 655, y: 0, width: 400, height: 240 });
  expect(frameOf(other)).toEqual({ x: 664, y: -1440, width: 400, height: 240 });
  expect(notchOf(own, notches)).toEqual({ width: 185, height: 33 });
  expect(notchOf(other, notches)).toEqual({ width: 0, height: 30 });
  expect(notchOf({ ...other, workArea: other.bounds }, notches)).toEqual({ width: 0, height: 24 }); // the menu bar hides by itself
});

test("only its own shape takes the pointer", () => {
  const frame = { x: 664, y: -1440, width: 400, height: 240 }, size = { width: 100, height: 30 }, on = (x, y) => isOn({ x, y }, frame, size);
  expect([on(864, -1440), on(814, -1420), on(914, -1411)]).toEqual([true, true, true]);
  expect([on(813, -1420), on(915, -1420), on(864, -1410), on(864, -1441)]).toEqual([false, false, false, false]);
});

test("a step says which display it is on, where the program knows", async () => {
  make({ plays: [[...heard, { is: "step", text: "Opening Notes", display: 3 }, 20, { is: "step", text: "Typing" }, 9000]] });
  control.toggle();
  await until(() => shown().some(([, text]) => text === "Typing"), "the steps");
  expect(seen.filter((v) => v?.phase === "working").map((v) => v.display)).toEqual([undefined, 3, undefined]);
});

for (const [what, play] of [["working", [...heard, 9000]], ["asking", [...heard, { is: "ask", ask: "a1", text: "Send it?" }]]]) test(`one that does not stop while ${what} is ended`, async () => {
  make({ real: what === "working", plays: [play], letGo: 60 });
  fs.writeFileSync(path.join(dir, "deaf"), "");
  control.toggle();
  await phase(what);
  const asked = Date.now(); // not when the program heard it, which on a busy computer is late
  control.toggle();
  expect(control.state()).toEqual({ on: false });
  await until(() => told("quit").length, "quit");
  expect(told("stop")).toHaveLength(1);
  expect(told("quit")[0].at - asked).toBeGreaterThanOrEqual(50);
  await until(() => isGone(told("start")[0].pid), "the program to be gone");
  expect(control.state()).toEqual({ on: false });
});

test("one that stops in time stays, also when nothing was under way", async () => {
  held();
  make({ plays: [[...heard, 9000], [...heard, 9000]], letGo: 200 });
  control.toggle();
  await phase("working");
  control.toggle(); control.toggle(); // pressed again at once
  await phase("working");
  later(260); // the time of the first stop is over
  expect(control.state().phase).toBe("working");
  control.toggle();
  await stopped();
  later(260);
  control.toggle();
  await phase("listening");
  control.toggle();
  later(260);
  await quiet();
  expect(told("quit")).toEqual([]);
  expect(told("start")).toHaveLength(1);
});

test("a press while the last one does not stop gets a program of its own, which stays", async () => {
  held();
  make({ plays: [[...heard, 9000], [...heard, 9000]], letGo: 80 });
  fs.writeFileSync(path.join(dir, "deaf"), "");
  control.toggle();
  await phase("working");
  control.toggle(); control.toggle();
  expect(control.state().phase).toBe("starting");
  later(80);
  await phase("working");
  later(160);
  await quiet();
  expect(control.state().phase).toBe("working");
  const [one, two, ...more] = told("start").map((l) => l.pid);
  expect(more).toEqual([]);
  await until(() => isGone(one), "the first program to be gone");
  expect(isGone(two)).toBe(false);
});

test("the bar closes after a while in which nothing was said, also when the program never says so", async () => {
  held();
  const levels = [];
  make({ level: (l) => levels.push(l), plays: [nothing, nothing], silence: 700 });
  control.toggle();
  await phase("listening");
  const from = Date.now();
  for (const n of [1, 2]) {
    await until(() => levels.length === n, "nothing to be said");
    later(300);
    await until(() => told("talk").length === n + 1, "the next talk");
  }
  await closing();
  expect(Date.now() - from).toBeGreaterThan(600);
  expect(told("talk").length).toBeGreaterThan(1);
  await until(() => told("stop").length === 1, "stop to reach it");
});

test("how loud it is goes to the bar alone, and is no word", async () => {
  held();
  const levels = [];
  make({ level: (l) => levels.push(l), silence: 300, plays: [[{ is: "level", level: 0 }, { is: "level", level: 0.4 }, { is: "level", level: 3 }, { is: "level" }, "second", { is: "level", level: 0.2 }, "third", { is: "level", level: 0.2 }, 9000]] });
  control.toggle();
  await phase("listening");
  const from = Date.now(), views = seen.length;
  for (const [n, next] of [[3, "second"], [4, "third"]]) {
    await until(() => levels.length === n, "the levels");
    later(100);
    go(next);
  }
  await until(() => levels.length === 5, "the levels");
  expect(levels.slice(0, 4)).toEqual([0, 0.4, 1, 0.2]);
  await closing(); // as in silence
  expect(Date.now() - from).toBeLessThan(700);
  expect(seen.length).toBe(views + 1); // the bar closing, and nothing for the levels
});

test("after an answer that asks something it listens at once, and closes when nothing is said", async () => {
  held();
  make({ silence: 150, plays: [[...heard, done({ asks: true })], [...heard, "worked", done({ asks: true })]] });
  control.toggle();
  await until(() => told("talk").length === 2 && control.state().phase === "working", "the second job");
  later(200);
  go("worked");
  await until(() => told("talk").length === 3, "the third talk"); // the second job took longer than that
  const from = Date.now();
  expect(shown().some(([name]) => name === "done")).toBe(false);
  await closing();
  expect(Date.now() - from).toBeGreaterThan(100);
  expect(Date.now() - from).toBeLessThan(1000);
  expect(new Set(told("talk").map((l) => l.id)).size).toBe(3);
  expect(told("start")).toHaveLength(1);
});

test("a press ends the wait for an answer", async () => {
  make({ plays: [[...heard, done({ asks: true })]] });
  control.toggle();
  await until(() => told("talk").length === 2, "the second talk");
  control.toggle();
  expect(control.state().on).toBe(false);
  await until(() => told("stop").length === 1, "stop");
});

test("a microphone that gives nothing is said, and the next press starts another program", async () => {
  held();
  make({ deaf: 80 });
  control.toggle();
  await phase("listening");
  await until(() => told("talk").length, "talk");
  later(80);
  expect((await phase("failed")).text).toBe("I can't hear the microphone");
  await until(() => isGone(told("start")[0].pid), "the program to be gone");
  control.toggle();
  expect(control.state().phase).toBe("starting");
  await until(() => told("start").length === 2 && told("talk").length === 2, "another program that listens");
});

test("a sound level or a word says that the microphone is there", async () => {
  held();
  const levels = [];
  make({ deaf: 100, level: (l) => levels.push(l), plays: [[{ is: "level", level: 0 }, "speak", ...heard, done()], [heard[0], 9000]] });
  control.toggle();
  await until(() => levels.length, "the level");
  later(200);
  go("speak");
  await phase("done");
  later(20);
  await until(() => told("talk").length === 2 && control.state().text === "Open the", "the second round");
  later(200);
  expect(control.state().phase).toBe("listening");
});

test("it is live from the press until it is closed, and not where it only says why it could not go on", async () => {
  held();
  make({ plays: [[...heard, done({ ok: false })], [...heard, { is: "exit" }]], shows: { done: 20, failed: 60 } });
  expect(control.state()).toEqual({ on: false });
  control.toggle();
  expect(control.state().live).toBe(true);
  await phase("failed");
  later(60);
  await until(() => control.state().phase === "failed" && !control.state().live, "the end of the program");
  expect(seen.filter((s) => s.on).map((s) => [s.phase, s.live]).filter(([name]) => name === "failed")).toEqual([["failed", true], ["failed", undefined]]); // after the first it went on
  expect(seen.filter((s) => s.on && s.phase !== "failed").every((s) => s.live)).toBe(true);
  control.toggle();
  expect(control.state().live).toBe(true);
  control.stop();
  expect(control.state()).toEqual({ on: false });
});

test("words said while it works are shown in place of the step, and then the step it is on by then", async () => {
  held();
  const levels = [], line = (text, final) => ({ is: "heard", text, final }), step = (text) => ({ is: "step", text });
  make({ said: 60, silence: 150, level: (l) => levels.push(l), plays: [[...heard, step("Opening Notes"), { is: "level", level: 0.5 }, line("wait", false), step("Typing Hi"), line("wait, write bye", true), "on", step("Typing Bye"), line("and", false), line("", true), "end", done(), line("too late", true)]] });
  control.toggle();
  await until(() => shown().at(-1)?.[1] === "wait, write bye", "the words");
  later(200);
  go("on");
  await until(() => shown().length === 13, "the step after the last words");
  later(200);
  go("end");
  await phase("done");
  later(20);
  await until(() => told("talk").length === 2, "the next talk");
  expect(shown().slice(5)).toEqual([["working", WORDS], ["working", "Opening Notes"], ["working", "wait"], ["working", "wait, write bye"], ["working", "Typing Hi"], ["working", "Typing Bye"], ["working", "and"], ["working", "Typing Bye"], ["done", ""], ["listening", ""]]);
  expect(seen.filter((v) => v?.words).map((v) => v.text)).toEqual(["wait", "wait, write bye", "and"]);
  expect(levels).toContain(0.5);
  later(60);
  await quiet();
  expect(told("talk")).toHaveLength(2);
  expect(told("stop")).toHaveLength(0);
});

test("words without an end give way to the step too, and nothing of them comes back after a stop", async () => {
  held();
  make({ unsaid: 60, plays: [[...heard, { is: "heard", text: "and", final: false }, "on", { is: "heard", text: "or", final: false }, 9000]] });
  control.toggle();
  await until(() => shown().at(-1)?.[1] === "and", "the first words");
  later(200);
  go("on");
  await until(() => shown().at(-1)[1] === "or", "the later words");
  expect(shown().slice(5)).toEqual([["working", WORDS], ["working", "and"], ["working", WORDS], ["working", "or"]]);
  control.toggle();
  later(120);
  await quiet();
  expect(control.state()).toEqual({ on: false });
});

test("words said while it asks leave the question there", async () => {
  make({ plays: [[...heard, { is: "heard", text: "Open the calendar please", final: true, after: 10 }, { is: "ask", ask: "a1", text: "Send the email?" }, done()]] });
  control.toggle();
  await phase("asking");
  await pause(20);
  expect(shown().at(-1)).toEqual(["asking", "Send the email?"]);
  control.answer(true);
  await phase("done");
});

test("a question that was answered by saying something else goes off the bar", async () => {
  make({ plays: [[...heard, { is: "answered", ask: "other", after: 10 }, { is: "answered", ask: "a1", after: "said" }, { is: "ask", ask: "a1", text: "Send the email?" }]] });
  control.toggle();
  await phase("asking");
  await pause(40);
  expect(control.state().phase).toBe("asking");
  go("said");
  expect((await phase("working")).text).toBe(WORDS);
  control.answer(true); // too late
  await quiet();
  expect(told("answer")).toHaveLength(0);
});

test("words start that time again, and nothing is closed while it works", async () => {
  held();
  make({ plays: [["first", heard[0], "rest", heard[1], "end", done()]], silence: 250 });
  control.toggle();
  await phase("listening");
  for (const [ms, name, text] of [[150, "first", "Open the"], [100, "rest", WORDS]]) {
    later(ms);
    go(name);
    await until(() => control.state().text === text, text);
  }
  later(400);
  go("end");
  expect((await phase("done")).text).toBe(""); // the answer is beside the pointer; it worked for longer than that
  later(20);
  await phase("listening");
  await closing();
});

test("another organization pays from the next job on, and what is being listened to is for it", async () => {
  held();
  const real = open;
  open = async () => ({ ...(await real()), token: org });
  make({ plays: [[], [...heard, "end", done()]] });
  const tokens = () => told("setup").map((l) => l.token);
  control.toggle();
  await until(() => told("talk").length === 1, "talk");
  control.look();
  expect(told("setup")).toHaveLength(1); // nothing changed
  org = "o2"; control.look();
  await phase("working");
  expect(told().map((l) => l.do)).toEqual(["start", "setup", "talk", "stop", "setup", "talk"]);
  org = "o3"; control.look(); // in the middle of a job
  go("end");
  await phase("done");
  later(20);
  await until(() => told("talk").length === 3, "the next talk");
  expect(tokens()).toEqual(["o1", "o2", "o3"]);
  control.toggle();
  org = "o4"; control.look(); // while the bar is closed
  control.toggle();
  await until(() => told("talk").length === 4, "the talk after that");
  expect(tokens()).toEqual(["o1", "o2", "o3", "o4"]);
});

test("one that changes while the token is on its way is asked for again", async () => {
  const real = open;
  open = async () => { const token = org; if (token === "o1") { org = "o2"; await pause(20); } return { ...(await real()), token }; };
  make();
  control.toggle();
  await until(() => told("talk").length, "talk");
  expect(told().map((l) => l.token ?? l.do)).toEqual(["start", "o1", "o2", "talk"]);
});

/** The program ends, and is started for the nth time. */
async function comesBack(n) {
  const { pid } = told("start")[n - 2];
  await until(() => isGone(pid), "the program to be gone");
  await until(() => { later(20); return told("start").length === n; }, "the program again");
}
for (const closes of ["before", "after"]) test(`macOS closes the program ${closes} it says it was allowed: it goes on by itself`, async () => {
  held();
  make({ allowed: { accessibility: false, screen: false } });
  fs.writeFileSync(path.join(dir, "closes"), JSON.stringify(closes));
  control.toggle();
  await until(() => control.state().what === "accessibility", "the first");
  control.allow("accessibility");
  await comesBack(2);
  await until(() => seen.filter((s) => s?.what === "screen").length === (closes === "after" ? 2 : 1), "the second, from the program again");
  control.allow("screen");
  await comesBack(3);
  await until(() => told("talk").some((l) => l.pid === told("start")[2].pid), "listening in the last one");
  later(400);
  await quiet();
  expect(control.state().phase).toBe("listening");
  const { pid } = told("start")[2];
  expect(told().filter((l) => l.pid === pid).map((l) => l.do)).toEqual(["start", "setup", "talk"]); // once
  expect(seen.some((s) => s?.phase === "failed")).toBe(false);
});

test("a program that keeps ending while something is to be allowed is given up on", async () => {
  held();
  make({ allowed: { screen: false } });
  fs.writeFileSync(path.join(dir, "dies"), "");
  control.toggle();
  await until(() => { later(50); return control.state().phase === "failed"; }, "the end of it");
  expect((await phase("failed")).text).toContain("stopped unexpectedly");
  later(400);
  await quiet();
  expect(told("start").length).toBeLessThanOrEqual(4);
});

test("closed while it is to come back, it stays closed", async () => {
  held();
  make({ allowed: { screen: false } });
  fs.writeFileSync(path.join(dir, "closes"), JSON.stringify("before"));
  control.toggle();
  await phase("allow");
  const { pid } = await until(() => told("start")[0], "start");
  control.allow("screen");
  await until(() => isGone(pid), "the program to be gone");
  control.toggle();
  await quiet();
  later(450);
  await quiet();
  expect(control.state()).toEqual({ on: false });
  expect(told("start")).toHaveLength(1);
});

test("one that ends in a job soon after something was allowed is still said", async () => {
  make({ allowed: { screen: false }, plays: [[...heard, 30, { is: "exit" }]] });
  control.toggle();
  await phase("allow");
  control.allow("screen");
  expect((await phase("failed")).text).toContain("stopped unexpectedly");
  expect(told("start")).toHaveLength(1);
});

test("another model picked while the bar is closed ends the program, and in a job it counts from the next", async () => {
  make({ plays: [[...heard, "end", done()]] });
  control.toggle();
  await phase("working");
  org = "o2"; control.look();
  expect(control.state().phase).toBe("working");
  go("end");
  await until(() => told("setup").length === 2, "the second setup");
  await phase("listening");
  control.toggle();
  control.look();
  await quiet();
  expect(shut).toBe(0);
  org = "o3"; control.look();
  expect(shut).toBe(1);
  await until(() => isGone(told("start")[0].pid), "the program to be gone");
});

test("why a plan gave no answer is said in place of the program's own words", async () => {
  const words = "Your Claude plan has reached its limit until 18:00.";
  let problem = words;
  make({ problem: () => problem, plays: [[...heard, done({ ok: false, text: "request failed: 403" })], [...heard, done({ ok: false, text: "Notes did not open." })]] });
  control.toggle();
  expect((await phase("failed")).text).toBe(words);
  problem = null;
  await until(() => shown().some(([, text]) => text === "Notes did not open."), "its own words");
});

test("what a question waits with for long is let go of, and is there again before the answer", async () => {
  held();
  make({ unused: 60, plays: [[...heard, { is: "ask", ask: "a1", text: "Send the email?" }, done()]] });
  control.toggle();
  await phase("asking");
  later(60);
  await until(() => shut === 1, "it to be let go of");
  control.answer(true);
  await phase("done");
  expect(told().map((l) => l.do)).toEqual(["start", "setup", "talk", "setup", "answer"]);
});

test("the press already says that it will ask", async () => {
  let warm = 0;
  make({ warm: () => { warm++; } });
  control.toggle();
  expect(warm).toBe(1);
  await phase("listening");
  expect(opened).toBe(1);
});

test("each talk carries the names there are by then", async () => {
  let names = ["Mates"];
  make({ names: () => names, plays: [[...heard, "end", done()]] });
  control.toggle();
  await phase("working");
  names = ["Mates", "Mia"];
  go("end");
  await until(() => told("talk").length === 2, "the next talk");
  expect(told("talk").map((l) => l.names)).toEqual([["Mates"], ["Mates", "Mia"]]);
});

test("the names are ours, the mates and the projects, short, once each, and not too many", () => {
  const named = (...list) => list.map((name) => ({ name }));
  expect(namesOf({ mates: named("Chief of Staff", " Mia ", "mia", "wingmate", ""), projects: [...named("Lyon Office Move in March", "Mia"), { name: "Inbox", inbox: true }] })).toEqual(["Casuro", "Wingmate", "Mates", "Chief of Staff", "Mia", "Lyon Office"]);
  expect(namesOf({ mates: [], projects: null })).toEqual(["Casuro", "Wingmate", "Mates"]);
  expect(namesOf({ mates: named(...Array.from({ length: 50 }, (_, i) => `Mate ${i}`)), projects: named("Last") })).toHaveLength(30);
});

test("each talk says how its text on the screen looks, as it is set by then", async () => {
  let text = { size: "medium", stay: 10 };
  make({ text: () => text });
  const press = async (n) => { control.toggle(); await until(() => told("talk").length === n, "talk"); control.toggle(); };
  await press(1);
  text = { size: "large", stay: 0 };
  await press(2);
  expect(told("talk").map((l) => l.text)).toEqual([{ size: "medium", stay: 10 }, { size: "large", stay: 0 }]);
  expect(told("start")).toHaveLength(1);
});

test("each talk says whether it may go ahead without asking, as it is set by then", async () => {
  let autopilot = true;
  make({ autopilot: () => autopilot });
  const press = async (n) => { control.toggle(); await until(() => told("talk").length === n, "talk"); control.toggle(); };
  await press(1);
  autopilot = false;
  await press(2);
  autopilot = true;
  await press(3);
  expect(told("talk").map((l) => l.autopilot)).toEqual([true, false, true]);
  expect(told("start")).toHaveLength(1);
});

// ---- lessons ----

const LESSON = { id: "l1", title: "Make a checklist", about: "Lists", steps: [{ do: "Open Notes", notes: "Notes is in front" }, { do: "Make a note", notes: "An empty note is open" }, { do: "Type a title", notes: "It has a title" }] };
const said = (why, lesson, more) => done({ why, text: "", ...(lesson && { lesson }), ...more });
const begun = [said("begin")], acted = (lesson) => [{ is: "looking" }, said("acted", lesson)], asked = (lesson) => [...heard, said("asked", lesson)];
const turns = () => told().filter((l) => l.teach || l.do === "run").map((l) => (l.do === "run" ? "run" : `${l.teach.at} ${l.teach.why}${l.teach.quiet ? " quiet" : ""}`));
const turned = (...all) => until(() => turns().length >= all.length, `turn ${all.length}`).then(() => expect(turns()).toEqual(all));
const at = () => control.state().lesson;

test("a lesson begins each step by itself, waits, goes on when one is done, and is finished after the last", async () => {
  make({ finished: 40, plays: [begun, ["first", ...acted("next")], [said("begin", "next")], begun, [{ is: "looking" }, "last", said("acted", "next")]] });
  control.teach(LESSON);
  expect(control.state()).toMatchObject({ on: true, live: true, phase: "starting", lesson: { title: "Make a checklist", at: 0, of: 3, do: "Open Notes" } });
  await turned("0 begin", "0 wait");
  expect(control.state()).toMatchObject({ phase: "listening", lesson: { at: 0 } });
  go("first");
  await turned("0 begin", "0 wait", "1 begin", "2 begin", "2 wait"); // the second was already as it should be
  expect(at()).toMatchObject({ at: 2, do: "Type a title" });
  go("last");
  await until(() => at()?.over, "the end");
  expect(control.state()).toMatchObject({ phase: "done", lesson: { title: "Make a checklist", over: true } });
  await closed();
  expect(control.state()).toEqual({ on: false });
  expect(turns()).toHaveLength(5);
  const [line] = told("talk");
  expect(line).toMatchObject({ on: true, names: [], text: { size: "medium", stay: 10 }, teach: { title: LESSON.title, about: LESSON.about, steps: LESSON.steps, at: 0, why: "begin" } });
  expect("quiet" in line.teach).toBe(false);
});

test("Autopilot is off in a lesson, whatever is set, and on again after it", async () => {
  make({ plays: [begun, asked("show"), [done()], []] });
  control.teach(LESSON);
  await phase("asking");
  control.answer(true);
  await turned("0 begin", "0 wait", "run", "0 begin");
  control.stop();
  control.toggle();
  await until(() => told("talk").length === 4, "an ordinary talk");
  expect(told().filter((l) => "autopilot" in l).map((l) => l.autopilot)).toEqual([false, false, false, false, true]);
  expect("teach" in told("talk")[3]).toBe(false);
  expect(control.state().lesson).toBeUndefined();
});

test("a step is shown only when the person asked, as a job of that step, and then it looks whether that did it", async () => {
  make({ plays: [[said("begin", "show")], acted("show"), asked("show"), [{ is: "step", text: "Opening Notes" }, { is: "ask", ask: "a1", text: "Open it?" }, done()], [said("begin", "next")]] });
  control.teach(LESSON);
  expect((await phase("asking")).text).toBe("Do this step for you?\nOpen Notes"); // a friend may have written it: nothing runs before a yes to its own words
  expect(turns()).toEqual(["0 begin", "0 wait", "0 wait"]);
  control.answer(true);
  await until(() => control.state().text === "Open it?", "what it does to ask too");
  expect(turns()).toEqual(["0 begin", "0 wait", "0 wait", "run"]);
  expect(told("run")[0]).toMatchObject({ text: "Open Notes", autopilot: false });
  control.answer(true);
  await turned("0 begin", "0 wait", "0 wait", "run", "0 begin", "1 begin");
  expect(shown()).toContainEqual(["working", "Opening Notes"]);
});

test("a no to showing a step does nothing and goes on listening", async () => {
  make({ plays: [begun, asked("show"), []] });
  control.teach(LESSON);
  await phase("asking");
  control.answer(false);
  await turned("0 begin", "0 wait", "0 wait");
  expect(told("run")).toEqual([]);
  expect(told("answer")).toEqual([]);
  expect(control.state()).toMatchObject({ phase: "listening", lesson: { at: 0 } });
});

test("back goes one step back, not before the first, and not when a step has only just begun", async () => {
  make({ plays: [begun, acted("next"), [said("begin", "back")], asked("back"), begun, asked("back")] });
  control.teach(LESSON);
  await turned("0 begin", "0 wait", "1 begin", "1 wait", "0 begin", "0 wait", "0 begin");
});

test("end, Esc, the shortcut and a stop each end the lesson and close the bar", async () => {
  make({ plays: [begun, asked("end")] });
  control.teach(LESSON);
  await closed();
  for (const how of [null, () => control.toggle(), () => control.stop()]) {
    fs.rmSync(path.join(dir, "told.jsonl"));
    fs.writeFileSync(path.join(dir, "plays.json"), JSON.stringify([begun, [how ? 9000 : done({ ok: false, stopped: true })]]));
    control.teach(LESSON);
    await until(() => turns().length === 2, "the wait");
    how?.();
    await closed();
    await quiet();
    expect(control.state()).toEqual({ on: false });
    expect(turns()).toHaveLength(2);
  }
});

test("a turn that failed is said and stays on the step, whatever else it says", async () => {
  make({ plays: [[said("begin", "next", { ok: false, text: "The AI did not answer." })], [{ is: "looking" }, said("acted", "next", { ok: false, text: "Nor now." })]] });
  control.teach(LESSON);
  await turned("0 begin", "0 wait", "0 wait");
  expect(shown().filter(([name]) => name === "failed")).toEqual([["failed", "The AI did not answer."], ["failed", "Nor now."]]);
});

test("one that is still busy is asked for the same turn again", async () => {
  make({ plays: [[done({ ok: false, text: "busy" })], begun] });
  control.teach(LESSON);
  await turned("0 begin", "0 begin", "0 wait");
  expect(shown().some(([name]) => name === "failed")).toBe(false);
});

test("after twelve looks at one step it looks no more until the person speaks, or the step is another", async () => {
  make({ plays: [begun, ...Array(12).fill(acted()), asked(), ...Array(12).fill(acted()), asked("next"), begun] });
  control.teach(LESSON);
  const twelve = Array(12).fill("0 wait");
  await turned("0 begin", ...twelve, "0 wait quiet", ...twelve, "0 wait quiet", "1 begin", "1 wait");
});

test("twelve looks count for one step alone", async () => {
  make({ plays: [begun, ...Array(11).fill(acted()), acted("next"), begun, acted()] });
  control.teach(LESSON);
  await turned("0 begin", ...Array(12).fill("0 wait"), "1 begin", "1 wait", "1 wait");
});

test("silence does not close a lesson, ten minutes without anything do, and a look begins them again", async () => {
  held();
  make({ deaf: 10 ** 9, plays: [begun, ["look", ...acted()]] });
  control.teach(LESSON);
  await turned("0 begin", "0 wait");
  later(9 * 60_000);
  expect(control.state().phase).toBe("listening");
  go("look");
  await turned("0 begin", "0 wait", "0 wait");
  later(9 * 60_000);
  expect(control.state().phase).toBe("listening");
  later(60_000);
  expect(control.state()).toEqual({ on: false });
});

test("the microphone counts as dead only where a lesson listens", async () => {
  held();
  make({ deaf: 80, plays: [["spoken", ...begun], ["looked", ...acted()]] });
  fs.writeFileSync(path.join(dir, "mute"), "");
  control.teach(LESSON);
  await turned("0 begin");
  later(5000);
  expect(control.state().phase).toBe("working");
  go("spoken");
  await turned("0 begin", "0 wait");
  later(40); go("looked"); // it looks: that it is there is clear
  await turned("0 begin", "0 wait", "0 wait");
  later(79);
  expect(control.state().phase).toBe("listening");
  later(1);
  expect(control.state()).toMatchObject({ phase: "failed", text: "I can't hear the microphone" });
  control.toggle(); // and a press goes on with that step
  await until(() => turns().length === 4, "the step again");
  expect(turns()[3]).toBe("0 wait");
});

test("Back and Next in the bar move on without asking, in the middle of a turn too, and the last Next finishes", async () => {
  make({ finished: 9000, plays: [begun, [], [9000], begun, [], [9000]] });
  await control.move("next"); // nothing is taught
  control.teach(LESSON);
  await turned("0 begin", "0 wait");
  void control.move("elsewhere");
  void control.move("next");
  await turned("0 begin", "0 wait", "1 begin");
  void control.move("back"); // while it works
  await turned("0 begin", "0 wait", "1 begin", "0 begin", "0 wait");
  void control.move("next"); void control.move("next"); // pressed twice at once: one turn
  await turned("0 begin", "0 wait", "1 begin", "0 begin", "0 wait", "2 begin");
  void control.move("next");
  expect(control.state()).toMatchObject({ phase: "done", lesson: { at: 2, over: true } });
  void control.move("back");
  await pause(30);
  expect(at().over).toBe(true);
  expect(turns()).toHaveLength(6);
  expect(told("start")).toHaveLength(1);
});

test("macOS closes the program for what it was allowed: the lesson goes on at its step", async () => {
  held();
  make({ allowed: { screen: false }, plays: [["never"]] });
  fs.writeFileSync(path.join(dir, "closes"), JSON.stringify("after"));
  control.teach(LESSON);
  await until(() => control.state().what === "screen", "the question");
  control.allow("screen");
  await turned("0 begin"); // in the one that is about to be closed
  await comesBack(2);
  await until(() => turns().length === 2, "the step again");
  expect(turns()).toEqual(["0 begin", "0 begin"]);
  expect(seen.some((s) => s?.phase === "failed")).toBe(false);
});

test("a step that could not be shown is not shown again by the next press", async () => {
  make({ real: true, plays: [begun, asked("show"), [{ is: "exit" }]] });
  control.teach(LESSON);
  await phase("asking");
  control.answer(true);
  expect((await phase("failed")).text).toContain("stopped unexpectedly");
  control.toggle();
  await turned("0 begin", "0 wait", "run", "0 wait");
});

test("another that pays takes over in the middle of a step", async () => {
  make({ plays: [begun, acted("next"), begun] });
  control.teach(LESSON);
  await turned("0 begin", "0 wait", "1 begin", "1 wait");
  org = "o2"; control.look();
  await turned("0 begin", "0 wait", "1 begin", "1 wait", "1 wait");
  expect(told().map((l) => l.do).slice(-3)).toEqual(["stop", "setup", "talk"]);
});

test("a lesson takes the place of what the bar was doing, and ends with the sign-in", async () => {
  make({ plays: [[...heard, 9000], begun] });
  control.toggle();
  await phase("working");
  control.teach(LESSON);
  await turned("0 begin", "0 wait");
  signedIn = false; control.look();
  expect(control.state()).toBe(null);
  control.teach(LESSON);
  await quiet();
  expect(control.state()).toBe(null);
  signedIn = true;
  expect(control.state()).toEqual({ on: false });
});

// ---- which AI it asks (mac-choice.cjs) ----

const CLOUD = [{ id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra" }, { id: "b/two", name: "Two" }];
function choosing({ claude = true, codex = true, cloud = true, kept, models = {} } = {}) {
  const world = { claude, codex, cloud, kept, org: "o1", checked: true, asked: [], models: { claude: [{ id: "sonnet", name: "Sonnet 5.5", default: true }, { id: "opus-old", name: "Opus 9", needs: "3.0.0" }, { id: "opus", name: "Opus 5.5" }], codex: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }, { id: "gpt-6.1-terra", name: "GPT-6.1-Terra" }], casuro: CLOUD, ...models } };
  world.choice = createMacChoice({
    keep: { read: () => world.kept, write: (v) => { world.kept = v; } },
    agents: () => (world.checked ? { claude: { ok: world.claude }, codex: { ok: world.codex } } : null),
    listed: () => ({ claude: { models: world.models.claude }, codex: { models: world.models.codex } }),
    plans: { open: async (what) => { world.asked.push(what); return "plan"; }, close: () => { world.asked.push("closed"); } },
    cloud: { signedIn: () => world.cloud, openOrg: () => world.org, macModels: () => world.models.casuro, openMac: async (model) => { world.asked.push(model); return "cloud"; } },
  });
  return world;
}
const now = (w) => { const { on, model } = w.choice.state(); return [on, model]; };

test("nothing picked: the Claude plan, else the ChatGPT plan, else Mates, and none of it is kept", async () => {
  for (const [with_, is] of [[{}, ["claude", "opus"]], [{ claude: false }, ["codex", "gpt-6.1-terra"]], [{ claude: false, codex: false }, ["casuro", "openai/gpt-6.1-terra"]]]) {
    const w = choosing(with_);
    expect(now(w)).toEqual(is);
    await w.choice.open();
    expect(w.kept).toBeUndefined();
  }
  expect(now(choosing({ models: { claude: [] } }))).toEqual(["claude", "opus"]); // not read yet
  expect(now(choosing({ models: { claude: [{ id: "small", name: "Small" }, { id: "big", name: "Big", default: true }] } }))).toEqual(["claude", "big"]); // a plan without Opus
});

test("it is here with any of the three, once the tools were looked at", () => {
  expect(choosing({ claude: false, codex: false }).choice.here()).toBe(true);
  expect(choosing({ cloud: false, claude: false }).choice.here()).toBe(true);
  expect(choosing({ cloud: false, claude: false, codex: false }).choice.here()).toBe(false);
  const w = choosing(); w.checked = false;
  expect(w.choice.here()).toBe(false);
});

test("a plan is asked without Mates, and Mates ends what ran for a plan", async () => {
  const w = choosing(), was = w.choice.payer();
  w.org = "o2";
  expect(w.choice.payer()).toBe(was); // whose organization is open is nothing to a plan
  w.choice.warm();
  expect(await w.choice.open()).toBe("plan");
  w.choice.choose("casuro", "b/two");
  expect(w.kept).toEqual({ on: "casuro", model: "b/two" });
  const here = w.choice.payer();
  expect(here).not.toBe(was);
  w.org = "o3";
  expect(w.choice.payer()).not.toBe(here);
  w.choice.warm(); // Mates has nothing to start
  expect(await w.choice.open()).toBe("cloud");
  expect(w.asked).toEqual([{ on: "claude", model: "opus" }, { on: "claude", model: "opus" }, "closed", "b/two"]);
});

test("what was picked stays while it cannot be used, and a model that is gone gives way", () => {
  expect(now(choosing({ claude: false, kept: { on: "claude", model: "sonnet" } }))).toEqual(["claude", "sonnet"]);
  expect(now(choosing({ kept: { on: "codex", model: "gone" } }))).toEqual(["codex", "gpt-6.1-terra"]);
  const w = choosing();
  w.choice.choose("codex");
  expect(w.kept).toEqual({ on: "codex", model: "gpt-6.1-terra" });
  expect(() => w.choice.choose("other", "x")).toThrow();
  expect(() => w.choice.choose("claude", 5)).toThrow();
});

test("Autopilot is on until it is switched off, also beside a model kept before there was one", () => {
  expect(choosing().choice.autopilot()).toBe(true);
  const w = choosing({ kept: { on: "codex", model: "gpt-6.1-terra" } });
  expect(w.choice.autopilot()).toBe(true);
  expect(w.choice.state().autopilot).toBe(true);
  w.choice.setAutopilot(false);
  expect(w.choice.autopilot()).toBe(false);
  expect(w.choice.state().autopilot).toBe(false);
  w.choice.setAutopilot(true);
  expect(w.choice.autopilot()).toBe(true);
  expect(() => w.choice.setAutopilot("no")).toThrow();
});

test("its text is medium and stays 10 seconds until another is picked, each by itself", () => {
  const w = choosing({ kept: { on: "codex", model: "gpt-6.1-terra", autopilot: false } });
  expect(w.choice.text()).toEqual({ size: "medium", stay: 10 });
  w.choice.setText({ size: "large" });
  w.choice.setText({ stay: 0 });
  expect(w.choice.state().text).toEqual({ size: "large", stay: 0 });
  expect(w.kept).toEqual({ on: "codex", model: "gpt-6.1-terra", autopilot: false, text: { size: "large", stay: 0 } });
  for (const wrong of [{ size: "huge" }, { stay: 5 }, { color: "red" }]) expect(() => w.choice.setText(wrong)).toThrow();
});

test("Autopilot and the model leave each other as they are", () => {
  const w = choosing(), was = w.choice.payer();
  w.choice.setAutopilot(false);
  expect(w.kept).toEqual({ autopilot: false }); // no model was picked by that
  expect(w.choice.payer()).toBe(was);
  w.claude = false;
  expect(now(w)).toEqual(["codex", "gpt-6.1-terra"]);
  w.choice.choose("casuro", "b/two");
  expect(w.kept).toEqual({ on: "casuro", model: "b/two", autopilot: false });
  w.choice.setAutopilot(true);
  expect(w.kept).toEqual({ on: "casuro", model: "b/two", autopilot: true });
});

test("what it hears with is fetched behind the first use, goes on where it was cut short, and is kept only when it is right", async () => {
  const files = ["turn/a.bin", "speech/b.bin"].map((to) => ({ to, url: `https://models.test/${to}`, size: to.length, sha256: createHash("sha256").update(to).digest("hex") }));
  const asked = [];
  let broken = true;
  const get = async (url) => { const name = url.slice("https://models.test/".length); asked.push(name); return new Response(broken && name.startsWith("speech") ? "x".repeat(name.length) : name); };
  const engine = engineOf({ speech: files, fetch: get });
  expect(engine.speech()).toBe(null);
  engine.speech(); // one download for both
  await until(() => asked.length === 2, "both files");
  await pause(30);
  broken = false;
  expect(engine.speech()).toBe(null);
  const folder = await until(() => engine.speech(), "the folder");
  expect(asked).toEqual(["turn/a.bin", "speech/b.bin", "speech/b.bin"]);
  expect(fs.readFileSync(path.join(folder, "speech/b.bin"), "utf8")).toBe("speech/b.bin");
  expect(engineOf({ speech: files, models: "/mine" }).speech()).toBe("/mine");
});

test("a built app takes nothing from around it for Wingmate: neither another program nor its settings", () => {
  const env = { MATES_MAC_HELPER: "/tmp/other", MATES_MAC_BRAIN: "/tmp/brain", HOME: "/Users/ada" };
  expect(trying(env, "/Applications/Mates.app/Contents/Resources/app.asar/electron")).toEqual({});
  expect(trying(env, "/Users/ada/mates/apps/desktop/electron")).toEqual({ MATES_MAC_HELPER: "/tmp/other", MATES_MAC_BRAIN: "/tmp/brain" });
});
