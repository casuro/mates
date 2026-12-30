import { afterAll, beforeAll } from "bun:test";
import fs from "node:fs";

/**
 * Short waits, the app's and a test's own, in their order but without the waiting: each comes due as soon as nothing else is left to do,
 * and Date.now() moves along. A wait of over a second is a real one: no test is meant to reach its end.
 */
const real = { setTimeout, clearTimeout, setInterval, clearInterval }, clockNow = Date.now, { fsyncSync } = fs;
const due = [], watching = [];
let on = false, moved = true, at = 0, turns = 0;
class Wait { unref() { return this; } ref() { return this; } }
const go = () => { turns = 5; setImmediate(next); };
function next() {
  if (--turns) return void setImmediate(next); // what is under way goes on first
  if (watching.length && (moved || !due.length)) { moved = false; go(); for (const look of watching.splice(0)) look(); return; } // a test looks after each move
  const w = due.reduce((a, b) => (b.at < a.at ? b : a), due[0]);
  if (!w) return;
  due.splice(due.indexOf(w), 1); at = Math.max(at, w.at);
  if (w.every) { w.at = at + w.every; due.push(w); }
  moved = true;
  go();
  w.run();
}
function wait(run, ms, args, every) {
  const w = Object.assign(new Wait(), { at: at + Math.max(1, ms), every, run: () => run(...args) });
  due.push(w);
  if (!turns) go();
  return w;
}
const asIs = (ms) => (ms < 2 ** 31 ? ms : 1); // what a timer makes of one too long
const drop = (otherwise) => (w) => { if (!(w instanceof Wait)) otherwise(w); else if (due.includes(w)) due.splice(due.indexOf(w), 1); };

/** For the whole of the test file that calls it. */
export function quickClock() {
  beforeAll(() => {
    on = true;
    globalThis.setTimeout = (run, ms = 0, ...args) => (asIs(ms) > 1000 ? real.setTimeout(run, ms, ...args) : wait(run, asIs(ms), args));
    globalThis.setInterval = (run, ms = 0, ...args) => (asIs(ms) > 1000 ? real.setInterval(run, ms, ...args) : wait(run, asIs(ms), args, Math.max(1, asIs(ms))));
    globalThis.clearTimeout = drop(real.clearTimeout);
    globalThis.clearInterval = drop(real.clearInterval);
    fs.fsyncSync = () => {}; // no test pulls the plug
    Date.now = () => clockNow() + Math.floor(at);
  });
  afterAll(() => { on = false; due.length = 0; Object.assign(globalThis, real); Date.now = clockNow; fs.fsyncSync = fsyncSync; });
}

/** Until the next moment worth a look: with the quick clock, each time it moved and all that followed is done. */
export const moment = () => new Promise((r) => { if (!on) return void real.setTimeout(r, 1); watching.push(r); if (!turns) go(); });
