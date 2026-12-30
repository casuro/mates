// What the person's Grok plan has used, as xAI's own program tells it: `grok usage --json`, which asks no model
// anything. No mate runs on Grok. The program keeps the sign-in: only whether there is one is looked at here, never what it says.

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { find, pathFor, direct } = require("./find.cjs");

const program = () => find("grok", { link: true });
const signIn = () => path.join(process.env.GROK_HOME || path.join(os.homedir(), ".grok"), "auth.json");
/** A key would be answered for in place of the plan. */
const env = (bin) => direct({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^XAI_/.test(k))), PATH: pathFor(bin) });

/** An error that names what the person has to do first: `setup` of PlanUsage in src/types.ts. */
const first = (setup, words) => Object.assign(new Error(words), { setup });
const NOT_HERE = () => first("install", "Grok is not installed.");
const SIGNED_OUT = () => first("signIn", "Grok is not signed in.");
const TOO_OLD = () => first("update", "This version of Grok cannot say what is used.");
const NO_ANSWER = "Grok did not answer. Try again in a minute.";

/** { ok, setup }, without starting the program: with no sign-in it might open one. */
async function status() {
  if (!(await program())) return { ok: false, setup: "install" };
  return fs.existsSync(signIn()) ? { ok: true } : { ok: false, setup: "signIn" };
}

const runs = (bin, args, signal) => new Promise((resolve) => {
  const child = execFile(bin, args, { env: env(bin), cwd: os.homedir(), signal, killSignal: "SIGKILL", maxBuffer: 256 * 1024, encoding: "utf8" }, (error, out, err) => resolve({ error, out, said: `${out}\n${err}` }));
  child.stdin?.end();
});

/** { plan?, windows } of the program's answer. */
function used(out) {
  let r = null; try { r = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)); } catch { /* said below */ }
  if (r?.status === "modelEndpoint") throw SIGNED_OUT(); // it works on a server of the person's own, not on the plan
  if (r?.status !== "ok" || !Number.isFinite(r.usedPercent) || r.partialFailure) throw new Error(NO_ANSWER);
  const period = String(r.period || "limit").trim(), resetsAt = Date.parse(r.resetsAt);
  return {
    ...(typeof r.plan === "string" && r.plan.trim() ? { plan: r.plan.trim() } : {}),
    windows: [{ label: period[0].toUpperCase() + period.slice(1), used: Math.min(100, Math.max(0, r.usedPercent)), ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) }],
  };
}

/** Whether this file is the program that has "usage". Asked once for each: a newer version is another file. */
let known = null;
const fileOf = (bin) => { const { dev, ino, size, mtimeMs } = fs.statSync(bin); return [bin, dev, ino, size, mtimeMs].join(" "); };
async function hasUsage(bin, signal) {
  const file = fileOf(bin);
  if (known === file) return true;
  const { said } = await runs(bin, ["--help"], signal), has = /^\s+usage\b/m.test(said);
  if (has) known = file;
  return has;
}

/** As claude.cjs has it. */
async function limits(signal) {
  const bin = await program();
  if (!bin) throw NOT_HERE();
  // Other programs are called grok too, and one of them would take "usage" for a question to its model.
  const has = await hasUsage(bin, signal);
  if (signal?.aborted) throw new Error(NO_ANSWER);
  if (!has) throw TOO_OLD();
  const { error, out, said } = await runs(bin, ["usage", "--json"], signal);
  if (signal?.aborted) throw new Error(NO_ANSWER);
  if (/unexpected argument|unrecognized|unknown (command|subcommand|flag|option)|required arguments/i.test(said)) throw TOO_OLD();
  if (/grok login|(log|sign)(ged)?[ -]?(in|out)\b|unauthenticated|not authenticated|authentication required/i.test(said)) throw SIGNED_OUT();
  if (error) throw new Error(NO_ANSWER);
  return used(out);
}

module.exports = { status, limits };
