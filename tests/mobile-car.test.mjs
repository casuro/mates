import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import { callScreen, obstacleScreen } from "../apps/mobile/src/car/screen";
import { tickedTimers } from "../apps/mobile/src/car/timers";
import { mateVoice } from "../apps/web/src/lib/mate-chat/voice-prompts";

// Mates in the car (apps/mobile/src/car, modules/car, plugins/with-carplay.js).

/** A clock whose own timers stand still, as a locked phone's do, until `fire`. */
function still() {
  let next = 1, time = 0;
  const native = new Map();
  const clock = {
    setTimeout: (run) => (native.set(next, run), next++),
    clearTimeout: (id) => void native.delete(id),
    setInterval: (run) => (native.set(next, run), next++),
    clearInterval: (id) => void native.delete(id),
  };
  const tick = tickedTimers(clock, () => time);
  return { clock, tick, native, to: (t) => (time = t), fire: (id) => native.get(id)?.() };
}

test("with the display off, a timer runs at the car's tick, once, with its arguments", () => {
  const { clock, tick, to, fire, native } = still(), ran = [];
  const id = clock.setTimeout((...args) => ran.push(args), 300, "a", 2);
  to(250); tick();
  expect(ran).toEqual([]);
  to(500); tick(); tick();
  expect(ran).toEqual([["a", 2]]);
  expect(native.size).toBe(0);
  fire(id);
  expect(ran).toHaveLength(1);
});

test("with the display on, the phone's own timer runs it, and a tick does not again", () => {
  const { clock, tick, to, fire } = still();
  let ran = 0;
  const id = clock.setTimeout(() => ran++, 100);
  to(100); fire(id); tick();
  expect(ran).toBe(1);
});

test("an interval goes on, and is not run twice for the same moment", () => {
  const { clock, tick, to, fire } = still();
  let ran = 0;
  const id = clock.setInterval(() => ran++, 500);
  to(500); tick(); fire(id);
  expect(ran).toBe(1);
  to(1000); fire(id); tick();
  expect(ran).toBe(2);
  clock.clearInterval(id);
  to(5000); tick();
  expect(ran).toBe(2);
});

test("one timer may clear another that is due, and one that fails stops none", () => {
  const { clock, tick, to } = still(), ran = [];
  let second;
  clock.setTimeout(() => { ran.push(1); clock.clearTimeout(second); throw new Error("no"); }, 10);
  second = clock.setTimeout(() => ran.push(2), 20);
  clock.setTimeout(() => ran.push(3), 30);
  to(50); tick();
  expect(ran).toEqual([1, 3]);
  clock.clearTimeout(undefined);
});

const mate = { id: "m1", name: "Mila", image: "file:///face.png", working: "file:///laptop.png" };
const call = { state: "off", muted: false, busy: false, problem: "" };
const shown = (voice) => voice.phases.find((phase) => phase.id === voice.phase);

test("the voice screen follows the call, as one screen", () => {
  const screens = [
    [call, "rest"],
    [{ ...call, state: "connecting" }, "connecting"],
    [{ ...call, state: "on" }, "listening"],
    [{ ...call, state: "on", busy: true }, "working"],
    [{ ...call, state: "on", busy: true, muted: true }, "muted"],
  ].map(([now, phase]) => {
    const voice = callScreen(mate, now, true);
    expect(voice.phase).toBe(phase);
    return voice;
  });
  expect(new Set(screens.map((voice) => voice.key)).size).toBe(1);
  expect(shown(screens[0]).actions.map((a) => a.id)).toEqual(["talk"]);
  expect(shown(screens[2]).actions.map((a) => a.id)).toEqual(["mute", "end"]);
  // CarPlay takes two buttons and throws at a name it does not know.
  for (const voice of screens) for (const phase of voice.phases) expect(phase.actions.length).toBeLessThanOrEqual(2);
});

test("what went wrong is said until the next call, and a list is offered only where there is a choice", () => {
  const failed = callScreen(mate, { ...call, problem: "The connection was lost" }, false);
  expect(shown(failed).title).toBe("The connection was lost");
  expect(failed.key).not.toBe(callScreen(mate, call, false).key);
  expect(failed.list).toBeUndefined();
  expect(callScreen(mate, call, true).list).toBe("Mates");
});

test("where nobody can be talked to, the screen says what to do on the iPhone", () => {
  for (const is of ["starting", "signed-out", "mac", "unfinished", "no-mates", "microphone"]) {
    const voice = obstacleScreen(is);
    expect(shown(voice).title.length).toBeGreaterThan(5);
  }
  expect(shown(obstacleScreen("microphone")).actions.map((a) => a.id)).toEqual(["talk"]);
});

test("somebody who drives is never sent to a screen, and other calls are as they were", () => {
  const driving = mateVoice("Mila", { driving: true });
  expect(driving.startsWith(mateVoice("Mila"))).toBe(true);
  expect(driving).toContain("There is no screen");
  expect(mateVoice("Mila")).not.toContain("driving");
});

const plugin = new URL("../apps/mobile/plugins/with-carplay.js", import.meta.url);
afterEach(() => { delete process.env.MATES_CARPLAY; });

test("a build asks Apple for CarPlay only when it is told to", () => {
  const source = fs.readFileSync(plugin, "utf8");
  expect(source).toContain('process.env.MATES_CARPLAY !== "1") return config');
  const swift = fs.readFileSync(new URL("../apps/mobile/modules/car/ios/CarScreen.swift", import.meta.url), "utf8");
  expect(swift).toContain("open class CarSceneBase");
  expect(source).toContain(": CarSceneBase {");
  const names = [...swift.matchAll(/tell\?\("(\w+)"/g)].map((m) => m[1]);
  const module = fs.readFileSync(new URL("../apps/mobile/modules/car/ios/CarModule.swift", import.meta.url), "utf8");
  const events = module.match(/Events\((.*)\)/)[1];
  for (const name of names) expect(events).toContain(`"${name}"`);
});
