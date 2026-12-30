import { afterAll, beforeAll, expect, setDefaultTimeout, test as one } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, spawnInside } from "./desktop-inside.mjs";

const electron = path.resolve(import.meta.dir, "../apps/desktop/electron");
const test = one.concurrent; // each program has a folder of its own
setDefaultTimeout(30_000);
let root;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-agents-"));
  // One file to start for each agent, which does what is in the folder it is given: macOS takes its time over every new program.
  for (const agent of ["claude", "codex"]) fs.writeFileSync(path.join(root, agent), `#!${process.execPath}\nrequire(process.env.HOME + "/script.cjs");`, { mode: 0o755 });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

let free = 6; // programs at a time
const waiting = [];

/**
 * One turn on a stand-in for the agent's program, `script`. `find` can only ever answer with the stand-in: a test
 * must never start the real one, which works on the person's plan. What is about processes themselves
 * (`real`) runs in a process of its own on a real program, and the rest in this one (desktop-inside.mjs).
 */
async function turn(agent, script, session, all = false, real = false) {
  return start(agent, script, `.run({
      cwd: ${JSON.stringify(root)}, prompt: "Hi", system: "You are Ada.", session: ${JSON.stringify(session)}, tools: { url: "http://127.0.0.1:1", token: "t" },
      onEvent: (e) => { if (${all} || e.kind === "done") console.log(JSON.stringify(e)); },
    });`, real);
}
async function start(agent, script, then, real = false) {
  if (!real) return inside(agent, script, then);
  return queued(agent, script, then);
}
/** The same call on the same script, with nothing started. */
async function inside(agent, script, then) {
  const home = fs.mkdtempSync(path.join(root, "home-")), bin = path.join(root, agent), out = [], log = [];
  const env = { ...process.env, HOME: home, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home };
  const globals = { process: { ...process, env }, console: { log: (text) => out.push(text), error: (text) => log.push(text) } };
  const its = load(path.join(electron, `agents/${agent}.cjs`), { also: ["./ended.cjs"], globals, modules: { "node:child_process": { spawn: spawnInside(() => script) }, "./find.cjs": { find: async () => bin } } });
  let over;
  const ends = new Promise((r) => { over = r; });
  // A call prints its answer last; a turn, "done".
  globals.console.log = (text) => { out.push(text); if (!/^\{"kind":"(?!done")/.test(text)) over(); };
  new Function("its", "console", `return its${then}`)(its, globals.console);
  await ends;
  await new Promise((r) => setTimeout(r, 2)); // what would still be said after the last
  const said = out.map((l) => JSON.parse(l));
  return { end: said.at(-1), said, log: log.map((l) => `${l}\n`).join("") };
}
async function queued(...a) {
  if (free) free--; else await new Promise((r) => waiting.push(r));
  try { return await ran(...a); } finally { if (waiting.length) waiting.shift()(); else free++; }
}
async function ran(agent, script, then) {
  const home = fs.mkdtempSync(path.join(root, "home-")), bin = path.join(root, agent);
  fs.writeFileSync(path.join(home, "script.cjs"), script);
  const code = `
    require(${JSON.stringify(path.join(electron, "agents/find.cjs"))}).find = async () => ${JSON.stringify(bin)};
    require(${JSON.stringify(path.join(electron, `agents/${agent}.cjs`))})${then}`;
  const p = Bun.spawn([process.execPath, "-e", code], { env: { ...process.env, HOME: home, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home }, stdout: "pipe", stderr: "pipe" });
  const [out, log] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const said = out.trim().split("\n").map((l) => JSON.parse(l));
  return { end: said.at(-1), said, log };
}
const prints = (text) => `process.stderr.write(${JSON.stringify(text)}); process.exitCode = 1;`;
const CRASH = "/x/cli.js:9\n  if (limit) { throw new Error('usage limit reached') }\n\nError: boom\n    at main (/x/cli.js:9:3) {\n  code: 'X'\n}\n\nNode.js v26.0.0\n";

for (const [agent, name] of [["claude", "Claude"], ["codex", "Codex"]]) {
  test(`${name}: a crash is one plain sentence, and the raw text is in the log`, async () => {
    const { end, log } = await turn(agent, prints(CRASH));
    expect(end).toEqual({ kind: "done", error: `${name} stopped unexpectedly. Send your message again.` });
    expect(log).toContain("Error: boom");
    expect(log).toContain("Node.js v26.0.0");
  });

  test(`${name}: one that ends without a word is said the same way`, async () => {
    expect((await turn(agent, "process.exit(3)", undefined, false, true)).end.error).toBe(`${name} stopped unexpectedly. Send your message again.`);
  });

  test(`${name}: a cause the person can act on keeps its own words`, async () => {
    for (const words of ["Not logged in · Please run /login", "You've hit your usage limit. Try again at 3pm.", "Claude AI usage limit reached, resets at 3pm", "Unable to connect. Check your internet connection"]) {
      const { end, log } = await turn(agent, prints(`Error: ${words}\n`));
      expect(end.error).toBe(words);
      expect(log).toBe("");
    }
  });
}

test("Claude: what it says of the turn itself keeps its own words", async () => {
  const result = { type: "result", is_error: true, result: "You've hit your limit · resets 3pm" };
  const { end } = await turn("claude", `console.log(${JSON.stringify(JSON.stringify(result))}); ${prints(CRASH)}`);
  expect(end.error).toBe(result.result);
});

test("Claude: a conversation that is not there any more is known, from either place it is said", async () => {
  const words = "No conversation found with session ID: 1";
  expect((await turn("claude", prints(`${words}\n`), "1")).end.gone).toBe(true);
  const result = JSON.stringify({ type: "result", is_error: true, errors: [words] });
  expect((await turn("claude", `console.log(${JSON.stringify(result)}); process.exitCode = 1;`, "1")).end.gone).toBe(true);
  expect((await turn("claude", prints(CRASH), "1")).end.gone).toBeUndefined();
});

// ---- what the plan has used

const limits = async (agent, script, after = "undefined", real = false) => (await start(agent, script, `.limits(${after}).then((ok) => console.log(JSON.stringify({ ok })), (e) => console.log(JSON.stringify({ error: e.message })));`, real)).end;
/** Answers line by line, as both programs do. `answer` is code with the message as `m`. */
const talks = (answer) => `
  const out = (o) => console.log(JSON.stringify(o));
  require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); ${answer} }).on("close", () => process.exit(0));`;
const claudeSays = (response) => talks(`if (m.type !== "control_request" || m.request.subtype !== "get_usage" || process.argv.includes("--resume")) process.exit(9); out({ type: "control_response", response: { request_id: m.request_id, ...${JSON.stringify(response)} } });`);
const codexSays = (response) => talks(`if (m.method === "initialize") out({ id: m.id, result: {} }); else if (m.method === "account/rateLimits/read") out({ id: m.id, ...${JSON.stringify(response)} }); else if (m.method !== "initialized") process.exit(9);`);

test("Claude: its limits, by name, and none it does not know", async () => {
  const row = (kind, percent, scope = null) => ({ kind, group: "x", percent, resets_at: "2026-12-30T10:00:00Z", scope });
  const rate_limits = { five_hour: null, limits: [row("session", 12), row("weekly_all", 34), row("weekly_scoped", 21, { model: { display_name: "Opus", id: null }, surface: null }), row("something_new", 99), row("session", null)] };
  const at = Date.parse("2026-12-30T10:00:00Z");
  expect(await limits("claude", claudeSays({ subtype: "success", response: { subscription_type: "max", rate_limits_available: true, rate_limits } }))).toEqual({ ok: { plan: "Max", windows: [{ label: "5h", used: 12, resetsAt: at }, { label: "Weekly", used: 34, resetsAt: at }, { label: "Weekly Opus", used: 21, resetsAt: at }] } });
});

test("Codex: its limits, by how long they last", async () => {
  const rateLimits = { limitId: "codex", planType: "plus", primary: { usedPercent: 92, windowDurationMins: 299, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 81, windowDurationMins: 10080, resetsAt: null } };
  expect(await limits("codex", codexSays({ result: { rateLimits } }))).toEqual({ ok: { plan: "Plus", windows: [{ label: "5h", used: 92, resetsAt: 1_800_000_000_000 }, { label: "Weekly", used: 81 }] } });
  const cap = { planType: "business", primary: null, secondary: null, individualLimit: { limit: "100", used: "30", remainingPercent: 70, resetsAt: 1_800_000_000 } };
  expect(await limits("codex", codexSays({ result: { rateLimits: cap } }))).toEqual({ ok: { plan: "Business", windows: [{ label: "Monthly", used: 30, resetsAt: 1_800_000_000_000 }] } });
});

test("a program too old, one that says nothing and one that hangs are said plainly", async () => {
  expect((await limits("claude", claudeSays({ subtype: "error", error: "Unsupported control request subtype: get_usage", error_code: "unsupported_request" }))).error).toBe("This version of Claude Code cannot say what is used. Update it to see that here.");
  expect((await limits("codex", codexSays({ error: { code: -32600, message: "Invalid request: unknown variant `account/rateLimits/read`" } }))).error).toBe("This version of Codex cannot say what is used. Update it to see that here.");
  expect((await limits("claude", claudeSays({ subtype: "success", response: { rate_limits: null } }))).error).toBe("Claude did not answer. Try again in a minute.");
  for (const [agent, name] of [["claude", "Claude"], ["codex", "Codex"]]) {
    expect((await limits(agent, prints(CRASH))).error).toBe(`${name} did not answer. Try again in a minute.`);
    const pid = path.join(root, `pid-${agent}`), hangs = `const c = new AbortController(), t = setInterval(() => { try { if (!require("node:fs").readFileSync(${JSON.stringify(pid)}, "utf8")) return; } catch { return; } clearInterval(t); c.abort(); }, 5); return c.signal;`;
    expect((await limits(agent, `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); require("node:fs").writeFileSync(${JSON.stringify(pid)}, String(process.pid));`, `(() => { ${hangs} })()`, true)).error).toBe(`${name} did not answer. Try again in a minute.`);
    expect(() => process.kill(Number(fs.readFileSync(pid, "utf8")), 0)).toThrow();
  }
});

test("Claude: what it says of its limits during a turn is passed on", async () => {
  const lines = [
    { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.83, resetsAt: 1_800_000_000 } },
    { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "overage" } },
    { type: "result", is_error: true, result: "Over." },
  ];
  const { said } = await turn("claude", lines.map((l) => `console.log(${JSON.stringify(JSON.stringify(l))});`).join("\n"), undefined, true);
  expect(said).toEqual([{ kind: "limits", windows: [{ label: "5h", used: 83, resetsAt: 1_800_000_000_000 }] }, { kind: "done", error: "Over." }]);
});

test("Codex: what it says of its limits during a turn is passed on, but not another model's", async () => {
  const news = (limitId, usedPercent) => ({ method: "account/rateLimits/updated", params: { rateLimits: { limitId, primary: { usedPercent, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: null } } });
  const { said } = await turn("codex", talks(`
    if (m.method === "turn/start") { for (const n of ${JSON.stringify([news("codex", 57), news("codex_other", 99), { method: "turn/completed", params: { turn: { status: "completed" } } }])}) out(n); }
    else if (m.id) out({ id: m.id, result: { config: {}, thread: { id: "t" } } });`), undefined, true);
  expect(said.filter((e) => e.kind !== "session")).toEqual([{ kind: "limits", windows: [{ label: "5h", used: 57, resetsAt: 1_800_000_000_000 }] }, { kind: "done" }]);
});

// ---- models

const listed = async (agent, script) => (await start(agent, script, `.models(AbortSignal.timeout(5000)).then((ok) => console.log(JSON.stringify({ ok })), (e) => console.log(JSON.stringify({ error: e.message })));`)).end;
const names = (list) => list.map((e) => e.name);

test("Claude: its models as it lists them, with the default folded into the one it stands for", async () => {
  const row = (value, more = {}) => ({ value, resolvedModel: `r-${value}`, displayName: `The ${value}`, description: "Good", supportedEffortLevels: ["low", "xhigh"], ...more });
  const says = (more) => talks(`if (m.request.subtype !== "initialize") process.exit(9); out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: ${JSON.stringify({ claude_code_version: "2.1.0", models: [row("default", { resolvedModel: "r-big" }), row("big", { supportsFastMode: true }), row("old", { overflow: true, supportedEffortLevels: undefined }), row("next", { description: "Requires Claude Code v2.2.10 or later" })], ...more })} } });`);
  const { ok } = await listed("claude", says({}));
  expect(ok).toMatchObject({ version: "2.1.0", update: "claude update" });
  expect(ok.models.map((m) => m.id)).toEqual(["big", "old", "next"]);
  expect(ok.models[0]).toMatchObject({ name: "The big", default: true, run: { id: "default" }, fast: {} });
  expect(names(ok.models[0].efforts)).toEqual(["Low", "Extra high"]);
  expect(ok.models[1]).toEqual({ id: "old", name: "The old", older: true, efforts: [], run: { about: "Good" } });
  expect(ok.models[2].needs).toBe("2.2.10");
  expect((await listed("claude", says({ fast_mode_disabled_reason: "not_on_this_plan" }))).ok.models[0].fast).toBeUndefined();
  const alone = (await listed("claude", says({ models: [row("default", { description: "Big 5 · For all" }), row("small")] }))).ok.models;
  expect(alone.map((m) => [m.name, Boolean(m.default)])).toEqual([["Big 5", true], ["The small", false]]);
});

test("Codex: its models, page by page, with the person's own default and no helpers", async () => {
  const row = (id, more = {}) => ({ id, model: id, displayName: id.toUpperCase(), hidden: false, isDefault: false, supportedReasoningEfforts: ["low", "max", "ultra", "persistent"].map((reasoningEffort) => ({ reasoningEffort })), defaultReasoningEffort: "low", serviceTiers: [], ...more });
  const says = (config) => talks(`if (m.method === "initialize") out({ id: m.id, result: { userAgent: "mates/0.177.4 (Mac)" } });
    else if (m.method === "model/list") out({ id: m.id, result: m.params.cursor ? { data: ${JSON.stringify([row("b", { serviceTiers: [{ id: "priority", name: "Fast", description: "2x" }] }), row("h", { hidden: true })])}, nextCursor: null } : { data: ${JSON.stringify([row("a", { isDefault: true })])}, nextCursor: "2" } });
    else if (m.method === "config/read") out({ id: m.id, result: { config: ${JSON.stringify(config)} } });`);
  const { ok } = await listed("codex", says({}));
  expect(ok).toMatchObject({ version: "0.177.4", update: "codex update" });
  expect(ok.models.map((m) => [m.id, Boolean(m.default), names(m.efforts), m.effort])).toEqual([["a", true, ["Low", "Max"], "low"], ["b", false, ["Low", "Max"], "low"]]);
  expect(ok.models[1]).toMatchObject({ fast: { note: "2x" }, run: { id: "b", tier: "priority" } });
  const theirs = (await listed("codex", says({ model: "b", model_reasoning_effort: "max" }))).ok.models;
  expect(theirs.map((m) => [m.id, Boolean(m.default), m.effort])).toEqual([["a", false, "low"], ["b", true, "max"]]);
});

test("a tool too old to list its models has none, and one that hangs is not taken for that", async () => {
  expect((await listed("claude", talks(`out({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "Unsupported" } });`))).ok.models).toEqual([]);
  expect((await listed("codex", talks(`if (m.id) out(m.method === "initialize" ? { id: m.id, result: {} } : { id: m.id, error: { message: "unknown variant" } });`))).ok.models).toEqual([]);
  expect((await listed("claude", "process.exit(1)")).error).toBe("Claude Code did not answer.");
  expect((await listed("codex", "process.exit(1)")).error).toBe("Codex stopped.");
});

/** The turn's command line or messages, with `on` as models.cjs says it. */
const started = async (agent, script, on) => (await start(agent, script, `.run({ cwd: ${JSON.stringify(root)}, prompt: "Hi", system: "s", tools: { url: "http://127.0.0.1:1", token: "t" }, on: ${JSON.stringify(on)}, onEvent: (e) => console.log(JSON.stringify(e)) });`)).said;

test("Claude: flags only for what was chosen, and how full the conversation is", async () => {
  const usage = { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 5, output_tokens: 5 };
  const script = `const out = (o) => console.log(JSON.stringify(o));
    out({ type: "system", subtype: "init", apiKeySource: "none", tools: [], session_id: "s" });
    out({ type: "assistant", message: { model: "big", usage: ${JSON.stringify(usage)}, content: [{ type: "text", text: process.argv.slice(2).filter((a, i, all) => /^--(model|effort|settings)$/.test(a) || /^--(model|effort|settings)$/.test(all[i - 1])).join(" ") }] } });
    out({ type: "assistant", parent_tool_use_id: "x", message: { model: "big", usage: { input_tokens: 9999 }, content: [] } });
    out({ type: "result", is_error: false, modelUsage: { "big[1m]": { contextWindow: 1000 }, small: { contextWindow: 9 } } });`;
  const all = await started("claude", script, { model: "big", effort: "max", fast: true });
  expect(all.find((e) => e.kind === "text").text).toBe('--model big --effort max --settings {"fastMode":true}');
  expect(all.find((e) => e.kind === "context")).toEqual({ kind: "context", used: 100, of: 1000 });
  expect((await started("claude", script, {})).some((e) => e.kind === "text")).toBe(false);
});

test("Codex: what was chosen goes with the turn, and normal speed is said too", async () => {
  const script = talks(`if (m.method === "turn/start") { const { model, effort, serviceTier } = m.params;
      out({ method: "item/completed", params: { item: { type: "agentMessage", text: JSON.stringify({ model, effort, serviceTier }) } } });
      out({ method: "thread/tokenUsage/updated", params: { threadId: "t", tokenUsage: { last: { totalTokens: 7 }, total: { totalTokens: 900 }, modelContextWindow: 70 } } });
      out({ method: "turn/completed", params: { turn: { status: "completed" } } }); }
    else if (m.id) out({ id: m.id, result: { config: {}, thread: { id: "t" } } });`);
  const text = async (on) => { const all = await started("codex", script, on); expect(all.find((e) => e.kind === "context")).toEqual({ kind: "context", used: 7, of: 70 }); return JSON.parse(all.find((e) => e.kind === "text").text); };
  expect(await text({ model: "g", effort: "max", fast: true, tier: "priority" })).toEqual({ model: "g", effort: "max", serviceTier: "priority" });
  expect(await text({ model: "g" })).toEqual({ model: "g", serviceTier: null });
  expect(await text({})).toEqual({});
});

test("Claude: what still comes out of a turn that was stopped for its tools does not take the place of the reason", async () => {
  // Written by a program of its own, so that it arrives after the first message was read and the agent killed, which it waits for.
  const late = JSON.stringify({ type: "result", is_error: false });
  const { end, said } = await turn("claude", `require("node:child_process").spawn("/bin/sh", ["-c", "while kill -0 $PPID 2>/dev/null; do sleep 0.01; done; echo '" + ${JSON.stringify(late)} + "'"], { stdio: ["ignore", "inherit", "ignore"] }).on("spawn", () =>
    console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none", tools: ["Bash"], session_id: "s" }))); setTimeout(() => {}, 5000);`, undefined, true, true);
  expect(end.error).toContain("tools a mate may not have (Bash)"); expect(said.length).toBe(1);
});

test("without tools it can only answer: none are asked for, none are allowed, and nothing of it is kept", async () => {
  const bare = async (agent, script) => (await start(agent, script, `.run({ cwd: ${JSON.stringify(root)}, prompt: "Hi", system: "s", on: {}, onEvent: (e) => console.log(JSON.stringify(e)) });`)).said;
  const claude = (tools) => `const out = (o) => console.log(JSON.stringify(o)); const argv = process.argv.slice(2);
    out({ type: "system", subtype: "init", apiKeySource: "none", tools: ${JSON.stringify(tools)}, session_id: "s" });
    out({ type: "assistant", message: { model: "m", content: [{ type: "text", text: JSON.stringify(argv) }] } }); out({ type: "result", is_error: false });`;
  const argv = JSON.parse((await bare("claude", claude([]))).find((e) => e.kind === "text").text);
  expect(argv).toContain("--no-session-persistence"); expect(argv[argv.indexOf("--tools") + 1]).toBe(""); expect(argv.join(" ")).not.toMatch(/mcp-config [^-]|allowedTools|WebSearch/);
  expect((await bare("claude", claude(["WebSearch"]))).at(-1).error).toContain("tools a mate may not have");

  const codex = (item) => talks(`if (m.method === "thread/start") globalThis.p = { ephemeral: m.params.ephemeral, environments: m.params.environments, off: m.params.config, args: process.argv.join(" "), token: process.env.MATES_TOKEN };
    if (m.method === "turn/start") { out({ method: "item/completed", params: { item: ${item} } }); out({ method: "turn/completed", params: { turn: { status: "completed" } } }); }
    else if (m.id) out({ id: m.id, result: { config: { mcp_servers: { mates: {}, x: {} } }, thread: { id: "t" } } });`);
  const p = JSON.parse((await bare("codex", codex(`{ type: "agentMessage", text: JSON.stringify(globalThis.p) }`))).find((e) => e.kind === "text").text);
  expect(p).toMatchObject({ ephemeral: true, environments: [], off: { "mcp_servers.mates.enabled": false, "mcp_servers.x.enabled": false } });
  expect(p.args).toContain('web_search="disabled"'); expect(p.args).not.toContain("mcp_servers.mates"); expect(p.token).toBeUndefined();
  for (const type of ["webSearch", "mcpToolCall"]) expect((await bare("codex", codex(`{ type: "${type}", server: "mates", tool: "open" }`))).at(-1).error).toContain("may not do");
});
