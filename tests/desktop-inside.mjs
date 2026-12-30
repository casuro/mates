import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";

// Stand-ins for the programs the desktop app starts, without a process for each: the same script a real one would run is run in this process, over streams.
// What is about processes themselves (starting, killing, exit codes) keeps a real one.

const later = setTimeout, forget = clearTimeout, soon = setImmediate; // the real ones, also where a test holds the clock
const FIRST = 2 ** 40; // no real program has such a pid
const living = new Set();
let next = FIRST;

export const isGone = (pid) => { if (pid >= FIRST) return !living.has(pid); try { process.kill(pid, 0); return false; } catch { return true; } };

/** A `spawn` that runs the program `scriptOf(bin)` here. It ends as a process does: by `process.exit`, a signal, or with nothing left to do. */
export const spawnInside = (scriptOf) => (bin, args, { env, signal, killSignal = "SIGTERM" }) => {
  const child = new EventEmitter(), pid = next++, input = new PassThrough(), waits = new Set(), out = new PassThrough(), err = new PassThrough(), onSignal = new Map();
  let reads = false;
  const here = () => living.has(pid);
  const end = (code, by = null) => {
    if (!living.delete(pid)) return;
    for (const w of waits) forget(w);
    soon(() => { out.end(); err.end(); child.emit("exit", code, by); soon(() => soon(() => child.emit("close", code, by))); });
  };
  const idle = () => { if (here() && !reads && !waits.size) end(own.exitCode ?? 0); };
  const to = (stream) => ({ write(text) { if (here()) soon(() => stream.write(text)); return true; } });
  const own = {
    env, pid, argv: [process.execPath, bin, ...args], stdout: to(out), stderr: to(err), exitCode: undefined,
    get stdin() { reads = true; return input; },
    on(name, f) { onSignal.set(name, f); },
    exit: (code) => end(code ?? own.exitCode ?? 0),
  };
  const wait = (f, ms) => { if (!here()) return null; const w = later(() => { waits.delete(w); f(); idle(); }, ms); waits.add(w); return w; };
  const stopWaiting = (w) => { waits.delete(w); forget(w); };
  Object.assign(child, {
    pid, stdout: out, stderr: err,
    stdin: new Writable({ write(text, _as, told) { soon(() => { if (here()) input.write(text); told(); }); }, final(told) { soon(() => { if (here()) input.end(); told(); }); } }),
    kill(name = "SIGTERM") { if (!here()) return false; const f = name !== "SIGKILL" && onSignal.get(name); if (f) soon(() => here() && f()); else end(null, name); return true; },
  });
  living.add(pid);
  const abort = () => { if (child.kill(killSignal)) child.emit("error", signal.reason); };
  if (signal?.aborted) soon(abort); else signal?.addEventListener("abort", abort, { once: true });
  soon(() => {
    if (!here()) return;
    new Function("process", "console", "require", "setTimeout", "clearTimeout", scriptOf(bin).replace(/^#!.*/, ""))(own, { log: (text) => own.stdout.write(`${text}\n`) }, createRequire(import.meta.url), wait, stopWaiting);
    idle();
  });
  return child;
};

/** One of the app's files on its own, with some of what it requires, and of what is global, in place of the real. They also reach the files in `also` that it requires. */
export function load(file, { modules = {}, globals = {}, also = [] } = {}) {
  const real = createRequire(file), module = { exports: {} }, dir = path.dirname(file);
  const names = Object.keys(globals);
  const requires = (name) => {
    if (Object.hasOwn(modules, name)) return { ...real(name), ...modules[name] };
    return also.includes(name) ? load(real.resolve(name), { modules, globals, also }) : real(name);
  };
  new Function("module", "exports", "require", "__dirname", "__filename", ...names, `${fs.readFileSync(file, "utf8")}\n//# sourceURL=${file}`)(module, module.exports, requires, dir, file, ...names.map((n) => globals[n]));
  return module.exports;
}
