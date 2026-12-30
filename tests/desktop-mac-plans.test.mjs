import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { load, spawnInside } from "./desktop-inside.mjs";

// Stand-ins only: a test must never start the real programs, which work on the person's plan.
const file = path.resolve(import.meta.dir, "../apps/desktop/electron/mac-plans.cjs");
const { createMacPlans, read, clock } = createRequire(import.meta.url)(file);
const inside = load(file, { modules: { "node:child_process": { spawn: spawnInside((bin) => (bin === program("claude") ? CLAUDE : CODEX)) } } }).createMacPlans; // the same scripts, without a process for each

let root, plans, home, app, timers;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-plans-"));
  home = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  process.env.STANDIN = root;
});
afterEach(async () => {
  timers?.mockRestore();
  app?.kill("SIGKILL");
  app = timers = null;
  await plans?.close();
  plans = null;
  delete process.env.STANDIN;
  if (home === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = home;
  fs.rmSync(root, { recursive: true, force: true });
});

// Both write down what they are told, and answer by the last words of the message.
const COMMON = `
  const fs = require("node:fs"), dir = process.env.STANDIN, keep = (o) => fs.appendFileSync(dir + "/log", JSON.stringify({ pid: process.pid, ...o }) + "\\n");
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  keep({ is: "start", args: process.argv.slice(2) });
  process.on("SIGTERM", () => process.exit(0));
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("close", () => { keep({ is: "end" }); process.exit(0); });
`;
const CLAUDE = `${COMMON}
  const LIMIT = ${JSON.stringify("You've hit your limit")};
  let system = null, seen = [], slow = null;
  const old = fs.existsSync(dir + "/old");
  const result = (more) => out({ type: "result", subtype: "success", is_error: false, usage: { input_tokens: 5, output_tokens: 2 }, ...more });
  lines.on("line", (l) => {
    const m = JSON.parse(l);
    if (m.type === "control_request") {
      if (m.request.subtype === "initialize") system ??= m.request.systemPrompt;
      if (m.request.subtype === "interrupt") { keep({ is: "interrupt" }); if (slow) { clearTimeout(slow); slow = null; result({ is_error: true, subtype: "error_during_execution" }); } }
      return out({ type: "control_response", response: { subtype: "success", request_id: m.request_id } });
    }
    const said = m.message.content;
    if (said === "/clear") { if (!old) { seen = []; out({ type: "conversation_reset" }); } return result({ result: old ? "/clear isn't available in this environment." : "" }); }
    const text = said.at(-1).text;
    keep({ is: "asked", system, before: seen, said: said.map((p) => p.text ?? p.source.media_type + ":" + p.source.data) });
    seen = [...seen, text];
    out({ type: "system", subtype: "init", apiKeySource: "none", tools: text === "tools" ? ["Bash"] : [] });
    if (text === "tools") return;
    if (text === "crash") process.exit(1);
    if (text === "limit") { out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Number(fs.readFileSync(dir + "/resets", "utf8")) } }); return result({ is_error: true, result: LIMIT }); }
    if (text === "signed out") return result({ is_error: true, result: "Not logged in · Please run /login" });
    const say = (t) => out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
    out({ type: "stream_event", event: { type: "message_start" } });
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } } });
    say("open ");
    slow = setTimeout(() => { slow = null; say("Notes"); result({ result: "open Notes" }); }, text === "slow" ? 60_000 : 30);
  });`;
const CODEX = `${COMMON}
  let next = 0; const systems = {}, slow = {};
  lines.on("line", (l) => {
    const m = JSON.parse(l), p = m.params || {}, answer = (result) => out({ id: m.id, result });
    if (m.method === "initialize") return answer({});
    if (m.method === "config/read") return answer({ config: { mcp_servers: { mine: {} } } });
    if (m.method === "thread/start") { const id = "t" + ++next; systems[id] = p; return answer({ thread: { id } }); }
    if (m.method === "thread/unsubscribe") { delete systems[p.threadId]; return answer({}); }
    if (m.method === "account/rateLimits/read") return answer({ rateLimits: { primary: { usedPercent: 100, resetsAt: Number(fs.readFileSync(dir + "/resets", "utf8")) }, secondary: { usedPercent: 40, resetsAt: 9e9 } } });
    const threadId = p.threadId, over = (status, error) => out({ method: "turn/completed", params: { threadId, turn: { id: "u", status, error } } });
    if (m.method === "turn/interrupt") { keep({ is: "interrupt", turn: p.turnId }); clearTimeout(slow[threadId]); answer({}); return over("interrupted"); }
    if (m.method !== "turn/start") return;
    const text = p.input.at(-1).text, th = systems[threadId];
    keep({ is: "asked", thread: threadId, system: th.baseInstructions, model: th.model, kept: !th.ephemeral, off: th.config, said: p.input.map((i) => i.text ?? i.url) });
    answer({ turn: { id: "u" } });
    if (text === "crash") process.exit(1);
    if (text === "tools") return out({ method: "item/started", params: { threadId, item: { type: "commandExecution" } } });
    if (text === "limit") return over("failed", { message: "x", codexErrorInfo: "usageLimitExceeded" });
    if (text === "signed out") return over("failed", { message: "x", codexErrorInfo: "unauthorized" });
    const say = (delta) => out({ method: "item/agentMessage/delta", params: { threadId, itemId: "i", delta } });
    out({ method: "thread/tokenUsage/updated", params: { threadId, tokenUsage: { last: { inputTokens: 5, outputTokens: 2 } } } });
    say("open ");
    slow[threadId] = setTimeout(() => { say("Notes"); over("completed"); }, text === "slow" ? 60_000 : 30);
  });`;

// Written once: macOS looks a new program over the first time it is started.
const bins = fs.mkdtempSync(path.join(os.tmpdir(), "mates-plans-bin-"));
afterAll(() => fs.rmSync(bins, { recursive: true, force: true }));
for (const [name, script] of [["claude", CLAUDE], ["codex", CODEX]]) fs.writeFileSync(path.join(bins, name), `#!${process.execPath}\n${script}`, { mode: 0o755 });
const program = (name) => path.join(bins, name);
const log = (is) => (fs.existsSync(path.join(root, "log")) ? fs.readFileSync(path.join(root, "log"), "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l)) : []).filter((l) => l.is === is);
async function until(what, ms = 5000) { const end = Date.now() + ms; for (;;) { const v = what(); if (v) return v; if (Date.now() > end) throw new Error("It did not come."); await Bun.sleep(10); } }

let to;
async function open(on, model = "m", create = inside) {
  plans ??= create({ claude: () => program("claude"), codex: async () => program("codex"), dir: path.join(root, "run") });
  return (to = await plans.open({ on, model }));
}
const ask = (text, { system = "RULES", stream = false, token = to.token, signal, content = text } = {}) => fetch(`${to.baseUrl}/chat/completions`, {
  method: "POST", signal, headers: { authorization: `Bearer ${token}` },
  body: JSON.stringify({ model: "m", stream, stream_options: { include_usage: true }, max_tokens: 800, messages: [{ role: "system", content: system }, { role: "user", content }] }),
});
const words = async (res) => (await res.json()).choices[0].message.content;
const events = async (res) => (await res.text()).split("\n\n").filter(Boolean).map((l) => l.slice(6)).map((l) => (l === "[DONE]" ? l : JSON.parse(l)));
/** The same in a program of its own, on Node as in the app: Bun's server does not tell that a client has left. */
async function inNode(on) {
  const [bin, dir] = [program(on), path.join(root, "run")].map((p) => JSON.stringify(p));
  app = Bun.spawn(["node", "-e", `require(${JSON.stringify(file)}).createMacPlans({ claude: () => ${bin}, codex: () => ${bin}, dir: ${dir} }).open({ on: "${on}", model: "m" }).then((to) => console.log(JSON.stringify(to)));`], { env: process.env, stdout: "pipe" });
  for await (const said of app.stdout) return JSON.parse(new TextDecoder().decode(said));
}
/** The end of today, when the limit is over. */
function resetsTonight() { const d = new Date(); d.setHours(23, 59, 0, 0); fs.writeFileSync(path.join(root, "resets"), String(d / 1000)); return d; }

for (const [on, name, plan] of [["claude", "Claude Code", "Claude"], ["codex", "Codex", "ChatGPT"]]) {
  test(`${name}: streamed text as it comes, with the picture, the rules and what it cost`, async () => {
    await open(on);
    const res = await ask("", { stream: true, content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } }, { type: "text", text: "step" }] });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const all = await events(res);
    expect(all.at(-1)).toBe("[DONE]");
    expect(all.slice(0, -1).flatMap((e) => e.choices.map((c) => c.delta.content)).filter(Boolean)).toEqual(["open ", "Notes"]);
    expect(all.at(-2).usage).toEqual({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
    const [asked] = log("asked");
    expect(asked.system).toBe("RULES");
    expect(asked.said).toEqual([on === "claude" ? "image/jpeg:QUJD" : "data:image/jpeg;base64,QUJD", "step"]);
  });

  test(`${name}: an answer nobody waits for is stopped, and the next one comes at once`, async () => {
    to = await inNode(on);
    const stop = new AbortController(), res = await ask("slow", { stream: true, signal: stop.signal });
    await res.body.getReader().read();
    stop.abort();
    await until(() => log("interrupt").length);
    expect(await words(await ask("next"))).toBe("open Notes");
  });

  test(`${name}: what goes wrong is one sentence, and the next request works`, async () => {
    await open(on, "m", on === "codex" ? createMacPlans : inside);
    const at = resetsTonight();
    const said = async (text) => { const res = await ask(text, { stream: true }); return [res.status, (await res.json()).error.message]; };
    expect(await said("limit")).toEqual([403, `Your ${plan} plan has reached its limit until ${clock(at)}.`]);
    expect(plans.problem()).toContain("has reached its limit");
    expect(await said("signed out")).toEqual([401, `${name} is not signed in.`]);
    expect((await said("tools"))[1]).toStartWith("Stopped: ");
    expect(await said("crash")).toEqual([502, `${plan} could not answer. Try again.`]);
    expect(await words(await ask("next"))).toBe("open Notes");
    expect(plans.problem()).toBe(null);
  });

  test(`${name}: everything ends with close, and with the app`, async () => {
    await open(on, "m", createMacPlans);
    await ask("step");
    await plans.close();
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    expect(log("start").filter((l) => alive(l.pid))).toEqual([]);
    await expect(ask("step")).rejects.toThrow();

    fs.rmSync(path.join(root, "log"));
    await inNode(on);
    const started = await until(() => { const l = log("start"); return l.length >= (on === "claude" ? 2 : 1) && l; });
    app.kill("SIGKILL");
    await until(() => started.every((l) => !alive(l.pid)));
  });
}

test("Claude: each request is answered with nothing before it, by programs that were open already", async () => {
  // The spare is started a second into an answer: here, when the test says so.
  const real = globalThis.setTimeout, late = [];
  timers = spyOn(globalThis, "setTimeout").mockImplementation((f, ms, ...more) => (ms === 1000 ? (late.push(f), real(() => {}, 0)) : real(f, ms, ...more)));
  await open("claude");
  await until(() => log("start").length === 2);
  for (const text of ["one", "two", "three"]) await words(await ask(text));
  const asked = log("asked");
  expect(asked.map((a) => a.before)).toEqual([[], [], []]);
  expect(new Set(asked.map((a) => a.pid)).size).toBe(1);
  // A question while a step is written, with rules of its own, goes to the other one.
  await Promise.all([ask("four"), ask("really?", { system: "QUESTIONS" })]);
  const [, , , ...both] = log("asked");
  expect(both.map((a) => a.system).sort()).toEqual(["QUESTIONS", "RULES"]);
  expect(new Set(both.map((a) => a.pid)).size).toBe(2);
  expect(log("start").length).toBe(2);
  late.pop()();
  await until(() => log("start").length === 3); // a spare again
  const { args } = log("start")[0];
  expect(args).toContain("--no-session-persistence");
  expect(args.join(" ")).not.toContain("RULES");
});

test("Claude: a version that cannot forget is used once", async () => {
  fs.writeFileSync(path.join(root, "old"), "");
  await open("claude");
  for (const text of ["one", "two", "three"]) expect(await words(await ask(text))).toBe("open Notes");
  const asked = log("asked");
  expect(asked.map((a) => a.before)).toEqual([[], [], []]);
  expect(new Set(asked.map((a) => a.pid)).size).toBe(3);
});

test("Codex: a conversation of its own for each request, which is not kept, in one program", async () => {
  await open("codex", "terra");
  await Promise.all([ask("one"), ask("two", { system: "QUESTIONS" })]);
  const asked = log("asked");
  expect(new Set(asked.map((a) => a.thread)).size).toBe(2);
  expect(asked.map((a) => a.system).sort()).toEqual(["QUESTIONS", "RULES"]);
  expect(asked.every((a) => !a.kept && a.model === "terra" && a.off["mcp_servers.mine.enabled"] === false)).toBe(true);
  expect(log("start").length).toBe(1);
});

test("the same choice goes on, and another one answers at the same address, once the last answer is given", async () => {
  const first = await open("claude"), again = await open("claude");
  expect({ ...again, expiresAt: 0 }).toEqual({ ...first, expiresAt: 0 });
  expect(first.expiresAt).toBeGreaterThan(Date.now() + 3600_000);
  await until(() => log("start").length === 2);
  const under = ask("step");
  await until(() => log("asked").length);
  const other = await open("codex", "terra");
  expect([other.baseUrl, other.token, other.planner, other.quick]).toEqual([first.baseUrl, first.token, "terra", "terra"]);
  expect(await words(await under)).toBe("open Notes");
  await words(await ask("two"));
  expect(log("asked")[1].model).toBe("terra");
});

test("only Wingmate is answered, and only this Mac is listened to", async () => {
  await open("claude");
  expect(new URL(to.baseUrl).hostname).toBe("127.0.0.1");
  expect((await ask("step", { token: "x" })).status).toBe(401);
  expect((await fetch(`${to.baseUrl}/models`)).status).toBe(401);
  const headers = { authorization: `Bearer ${to.token}` };
  expect((await (await fetch(`${to.baseUrl}/models`, { headers })).json()).data.map((m) => m.id)).toEqual(["m"]);
  expect((await fetch(`${to.baseUrl}/else`, { headers })).status).toBe(404);
  expect((await fetch(`${to.baseUrl}/chat/completions`, { method: "POST", headers, body: "{" })).status).toBe(400);
  expect((await ask("", { content: [{ type: "image_url", image_url: { url: "https://x.y/z.png" } }] })).status).toBe(400);
  expect(log("asked")).toEqual([]);
});

test("a program that is not there is said when it is opened", async () => {
  plans = createMacPlans({ claude: () => null, codex: async () => null, dir: root });
  await expect(plans.open({ on: "claude", model: "m" })).rejects.toThrow("Claude Code is not installed.");
  await expect(plans.open({ on: "codex", model: "m" })).rejects.toThrow("Codex is not installed.");
});

test("a time is said with its day when that is not today, and earlier replies are part of what is asked", () => {
  const now = new Date(2026, 11, 27, 9, 0).getTime();
  expect(clock(new Date(2026, 11, 27, 15, 0).getTime(), now)).toBe("15:00");
  expect(clock(new Date(2026, 11, 29, 15, 0).getTime(), now)).toBe("Tuesday, 15:00");
  expect(clock(new Date(2027, 0, 9, 15, 0).getTime(), now)).toBe("9 January, 15:00");
  expect(read({ messages: [{ role: "system", content: "S" }, { role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] }))
    .toEqual({ system: "S", parts: ["The user:", "a", "Your reply was:", "b", "The user:", "c"].map((text) => ({ text })) });
});
