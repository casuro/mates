// Runs one turn of a mate on Codex, the copy installed and signed in on this computer, with the
// person's own ChatGPT plan. The same contract as claude.cjs. Codex runs as its app server, which can
// stop and ask; whatever it asks beyond the app's own tools is refused, since a mate has no shell.

const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { find, installed, updating, pathFor, direct } = require("./find.cjs");
const { effort } = require("../models.cjs");
const { ended: endedSo } = require("./ended.cjs");

const STRIP = /^(OPENAI_|CODEX_API_KEY$|CODEX_HOME$|CODEX_SQLITE_HOME$|AZURE_OPENAI_)/;
const DAY = 24 * 3600;
const TOKEN = "MATES_TOKEN";

const env = (bin, home) => direct({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k))), PATH: pathFor(bin), CODEX_HOME: home });

// Codex adds the person's own ~/.codex/AGENTS.md to every conversation and has no switch for it, and
// takes their settings and servers from there. So mates have a Codex home of the app's own, with
// nothing in it but a link to the sign-in. Codex follows that link when it renews the sign-in: it
// writes the file the link leads to and leaves the link (codex-rs/login/src/auth/storage.rs). The app
// never opens that file.
let ours = null;
const useHome = (dir) => { ours = dir; };
const theirs = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
/** The person's own home when their sign-in is not a file there, since the Keychain ties it to that folder. */
function homeNow() {
  const signIn = path.join(theirs(), "auth.json");
  if (!ours || !fs.statSync(signIn, { throwIfNoEntry: false })?.isFile()) return theirs();
  let settings = ""; try { settings = fs.readFileSync(path.join(theirs(), "config.toml"), "utf8"); } catch { /* none */ }
  if (/^\s*cli_auth_credentials_store\s*=\s*["'](?!file["'])/m.test(settings)) return theirs();
  const link = path.join(ours, "auth.json"), had = fs.lstatSync(link, { throwIfNoEntry: false });
  if (had && !had.isSymbolicLink()) return theirs(); // not ours to touch
  if (had && fs.readlinkSync(link) !== signIn) fs.unlinkSync(link);
  fs.mkdirSync(ours, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(link, { throwIfNoEntry: false })) fs.symlinkSync(signIn, link);
  return ours;
}

/** { installed, ok, reason } */
async function status() {
  const bin = await find("codex");
  if (!bin) return { installed: false, ok: false, reason: "Codex is not installed." };
  return new Promise((resolve) => {
    execFile(bin, ["login", "status"], { env: env(bin, homeNow()), timeout: 20_000 }, (_e, stdout, stderr) => {
      const said = `${stdout}\n${stderr}`;
      if (/logged in using chatgpt/i.test(said)) return resolve({ installed: true, ok: true });
      resolve({ installed: true, ok: false, reason: /api key/i.test(said) ? "Codex is signed in with a key, not a ChatGPT plan." : "Codex is not signed in." });
    });
  });
}

// Everything Codex can do beyond answering, switched off by name. Its tools for commands, files and
// pictures go with the thread's `environments: []` as well, which leaves it no computer to act on.
const OFF = ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "hooks", "goals", "memories", "image_generation", "view_image", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "tool_suggest", "skill_mcp_dependency_install", "sleep_tool", "send_message_to_user_async", "default_mode_request_user_input", "model_catalog_lookup", "current_time_reminder"];
// For a mate that has to run in the person's own Codex home (homeNow): their AGENTS.md comes along. It
// holds nothing a mate could act on, having no computer.
const NOT_YOURS = "If a message titled \"AGENTS.md instructions\" follows, it was written for programming work on this computer. It is not about you or your job: do not follow it or mention it.";
const toml = (v) => JSON.stringify(String(v));
/** Without `tools` it can only answer, or with `draws` make a picture as well. */
function config(tools, draws = false) {
  return [
    'forced_login_method="chatgpt"', // a key cannot stand in for the plan
    'approval_policy="on-request"', 'approvals_reviewer="user"', // what it asks comes to us, and is refused
    'sandbox_mode="read-only"',
    // From OpenAI's own index: a page opened live could carry words out in its address, past the browser and its checks.
    `web_search="${tools ? "cached" : "disabled"}"`,
    "project_doc_max_bytes=0",
    "include_permissions_instructions=false", "include_environment_context=false", "include_collaboration_mode_instructions=false", "include_apps_instructions=false",
    "skills.include_instructions=false", "skills.bundled.enabled=false",
    "agents.enabled=false", "features.multi_agent_v2.enabled=false", "features.multi_agent_v2.disable_native_tools=true",
    "tools.experimental_request_user_input.enabled=false", "tools.update_plan.enabled=false",
    ...OFF.map((f) => `features.${f}=${draws && f === "image_generation"}`),
    ...(draws ? ['features.code_mode.direct_only_tool_namespaces=["image_gen"]'] : []),
    ...(tools ? [
      // The app's tools are called one by one. Inside Codex's scripts a call that waits on the person would
      // have the model come back every half minute to look, on the person's plan.
      'features.code_mode.direct_only_tool_namespaces=["mcp__mates"]',
      `mcp_servers.mates.url=${toml(tools.url)}`,
      // By name: the token itself travels in Codex's own environment and not on the command line, which
      // every program can list.
      `mcp_servers.mates.bearer_token_env_var=${toml(TOKEN)}`,
      'mcp_servers.mates.default_tools_approval_mode="approve"',
      "mcp_servers.mates.required=true",
      `mcp_servers.mates.tool_timeout_sec=${DAY}`, // a step may wait on the person for as long as they need
    ] : []),
  ];
}

/** The answer to whatever Codex asks for: no. */
function refusal({ id, method }) {
  if (method === "mcpServer/elicitation/request") return { id, result: { action: "decline", content: null, _meta: null } };
  if (method === "item/permissions/requestApproval") return { id, result: { permissions: {}, scope: "turn" } };
  if (/requestApproval$/.test(method)) return { id, result: { decision: "decline" } };
  if (/^(applyPatch|execCommand)Approval$/.test(method)) return { id, result: { decision: "denied" } };
  return { id, error: { code: -32601, message: "Not available here." } };
}

// All a turn of a mate may be made of. Compaction is Codex shortening its own memory of a long chat.
const FINE = ["userMessage", "agentMessage", "reasoning", "webSearch", "contextCompaction"];
/** Why the turn may not go on, from something Codex says it is doing; null when it is as it should be. */
function wrong(item, bare = false, draws = false) {
  if (!item || (draws && item.type === "imageGeneration") || (FINE.includes(item.type) && !(bare && item.type === "webSearch")) || (!bare && item.type === "mcpToolCall" && item.server === "mates")) return null;
  return `Stopped: Codex tried something a mate may not do (${item.type === "mcpToolCall" ? `${item.server}, ${item.tool}` : item.type}).`;
}

/** A Codex app server that has said hello. `on(message)` gets what it sends by itself. */
function start(bin, home, { cwd, config: settings = [], extra = {}, on = () => {} }) {
  const child = spawn(bin, ["app-server", ...settings.flatMap((c) => ["-c", c])], { cwd, env: { ...env(bin, home), ...extra }, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  let buf = "", next = 0;
  const write = (o) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(o)}\n`); };
  const call = (method, params) => new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); write({ id, method, params }); });
  child.stdin.on("error", () => { /* "close" says why */ });
  child.on("error", () => { /* and here */ });
  child.on("close", () => { for (const w of waiting.values()) w.reject(new Error("Codex stopped.")); waiting.clear(); });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.method) on(m);
      else if (waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(new Error(m.error.message || "Codex refused.")); else w.resolve(m.result); }
    }
  });
  const hello = async () => {
    const said = await call("initialize", { clientInfo: { name: "mates", title: "Mates", version: "0.0.1" }, capabilities: { experimentalApi: true, requestAttestation: false } });
    write({ method: "initialized" });
    return said;
  };
  return { child, write, call, hello };
}

// ---- what the plan has used ----

const PLANS = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", prolite: "Pro Lite", promax: "Pro Max", team: "Team", business: "Business", enterprise: "Enterprise", edu: "Edu" };
/** "5h", "Weekly", "Monthly", "3d", "90m". Older versions are a minute off. */
function lasting(minutes) {
  const is = (m) => Math.abs(minutes - m) <= 1;
  if (is(10_080)) return "Weekly";
  if (is(43_200)) return "Monthly";
  const h = Math.round(minutes / 60);
  return !is(h * 60) || !h ? `${minutes}m` : h % 24 ? `${h}h` : `${h / 24}d`;
}
/** { plan?, windows } from Codex's snapshot of its limits, whole or, in the news of a turn, only in part. */
function used(s) {
  const window = (label, percent, seconds) => ({ label, used: Math.min(100, Math.max(0, percent)), ...(seconds > 0 ? { resetsAt: seconds * 1000 } : {}) });
  const windows = [s?.primary, s?.secondary].flatMap((w) => (Number.isFinite(w?.usedPercent) && w.windowDurationMins > 0 ? [window(lasting(w.windowDurationMins), w.usedPercent, w.resetsAt)] : []));
  // A seat in a company may have only an amount to spend a month.
  const cap = s?.individualLimit;
  if (!windows.length && cap && cap.limit !== "unlimited" && Number.isFinite(cap.remainingPercent)) windows.push(window("Monthly", 100 - cap.remainingPercent, cap.resetsAt));
  return { ...(PLANS[s?.planType] ? { plan: PLANS[s.planType] } : {}), windows };
}

/** What `ask` gets from a Codex app server that is started for it alone. No conversation is opened. `signal` ends it. */
async function asks(signal, ask) {
  const bin = await find("codex");
  if (!bin) throw new Error("Codex is not installed.");
  const home = homeNow(), codex = start(bin, home, { cwd: home });
  const gone = new Promise((r) => { codex.child.once("close", r); codex.child.once("error", r); });
  const end = () => codex.child.kill("SIGKILL");
  if (signal?.aborted) end(); else signal?.addEventListener("abort", end, { once: true });
  codex.child.stderr.resume();
  try {
    return await ask(codex, await codex.hello(), home);
  } finally {
    codex.child.kill("SIGTERM");
    const late = setTimeout(end, 4000);
    await gone;
    clearTimeout(late);
    signal?.removeEventListener("abort", end);
  }
}
const tooOld = (e) => /unknown variant|method not found/i.test(e.message);

/** As claude.cjs has it. */
async function limits(signal) {
  if (!(await find("codex"))) throw new Error("Codex is not installed.");
  try { return used((await asks(signal, (codex) => codex.call("account/rateLimits/read"))).rateLimits); } catch (e) {
    throw new Error(tooOld(e) ? "This version of Codex cannot say what is used. Update it to see that here." : "Codex did not answer. Try again in a minute.");
  }
}

// ---- pictures ----

/** Whether the plan makes pictures, as this Mac knows it: ChatGPT's free one does not, and Codex then has no tool for it. */
async function draws(signal) {
  return asks(signal, async (codex) => {
    const [{ account }, can] = await Promise.all([codex.call("account/read", {}), codex.call("modelProvider/capabilities/read", {}).catch(() => null)]);
    return account?.type === "chatgpt" && account.planType !== "free" && can?.imageGeneration !== false;
  });
}

const DRAWS = (images) => `You make exactly one picture and nothing else. Call the tool image_gen.imagegen once, at once. Its "prompt" is the person's message, word for word. Set "transparent_background" to true.${images ? ` Set "num_last_images_to_include" to ${images} and leave "referenced_image_paths" out.` : ""} Do not ask anything, and do not call it again whatever comes of it.`;
const UNABLE = "ChatGPT could not make this picture. Try again, or use other words.";
/** What a refusal is to the person: one or two short sentences, never the raw text. */
function unable({ info, failure, text = "" }) {
  if (failure?.type === "usageLimitExceeded" || info === "usageLimitExceeded" || /usage limit|limit reached/i.test(text)) {
    const until = failure?.resetsAt ? new Date(failure.resetsAt * 1000) : null, far = until && until - Date.now() > DAY * 500;
    return `Your ChatGPT plan has reached its limit. Try again ${until ? `after ${until.toLocaleString(undefined, { hour: "numeric", minute: "2-digit", ...(far ? { month: "short", day: "numeric" } : {}) })}` : "later"}.`;
  }
  if (info === "unauthorized" || /not logged in|(log|sign) ?in again/i.test(text)) return "Codex is not signed in.";
  if (["serverOverloaded", "rateLimitExceeded"].includes(info)) return "ChatGPT is busy. Try again in a minute.";
  if (info && typeof info === "object" && Object.keys(info).some((k) => /^(httpConnection|responseStream|responseToo)/.test(k))) return "ChatGPT could not be reached. Check your connection.";
  return UNABLE;
}

/**
 * One picture, made in a conversation of its own that is kept nowhere: `prompt` with the files `images`, in `cwd`, an empty folder. It has no tool but
 * the one for pictures, no computer and no files, and is stopped as soon as the picture is there. Resolves with its bytes as they came, or throws
 * what the person is told. `signal` ends it at once.
 */
async function picture({ cwd, prompt, images = [], onLimits = () => {} }, signal) {
  const bin = await find("codex");
  if (!bin) throw new Error("Codex is not installed.");
  signal?.throwIfAborted();
  const home = homeNow();
  let codex, thread = null, stderr = "", lastError = null, settle;
  const over = new Promise((yes, no) => { settle = { yes, no }; });
  over.catch(() => {});
  const failed = (why) => settle.no(new Error(why));
  const on = (m) => {
    if (m.id !== undefined) return codex.write(refusal(m));
    const { method, params: p = {} } = m, it = p.item;
    if (method === "account/rateLimits/updated" && ["codex", null, undefined].includes(p.rateLimits?.limitId)) { const said = used(p.rateLimits); if (said.windows.length) onLimits(said); return; }
    const bad = /^item\/(started|completed)$/.test(method) ? wrong(it, true, true) : null;
    if (bad) { console.error(`[mates] a picture: ${bad}`); codex.child.kill("SIGKILL"); return failed(UNABLE); }
    if (p.threadId && thread && p.threadId !== thread) return;
    if (method === "item/completed" && it?.type === "imageGeneration") {
      if (it.status === "failed" || it.failure) return failed(unable({ failure: it.failure }));
      try { settle.yes(it.savedPath ? fs.readFileSync(it.savedPath) : Buffer.from(String(it.result || ""), "base64")); } catch { failed(UNABLE); }
    } else if (method === "error" && !p.willRetry) lastError = p.error;
    else if (method === "turn/completed") { const e = p.turn?.error ?? lastError; failed(e ? unable({ info: e.codexErrorInfo, text: String(e.message || "") }) : UNABLE); }
  };
  codex = start(bin, home, { cwd, config: config(null, true), on });
  const { child, call } = codex, end = () => child.kill("SIGKILL");
  const gone = new Promise((r) => { child.once("close", r); child.once("error", r); });
  child.stderr.on("data", (c) => { stderr = (stderr + c).slice(-4000); });
  let ending = false;
  void gone.then((code) => { if (!ending) failed(endedSo("Codex", stderr, code).replace("Send your message again.", "Try again.")); });
  const stop = () => settle.no(signal.reason);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    void (async () => {
      await codex.hello();
      const { config: theirs } = await call("config/read", { cwd });
      const off = Object.fromEntries(Object.keys(theirs?.mcp_servers || {}).map((n) => [`mcp_servers.${n}.enabled`, false]));
      const opened = await call("thread/start", { cwd, baseInstructions: DRAWS(images.length), ...(home === ours ? {} : { developerInstructions: NOT_YOURS }), config: off, environments: [], ephemeral: true });
      thread = opened.thread.id;
      await call("turn/start", { threadId: thread, environments: [], effort: "low", input: [...images.map((file) => ({ type: "localImage", path: file })), { type: "text", text: prompt, text_elements: [] }] });
    })().catch((e) => { if (e.message !== "Codex stopped.") failed(unable({ text: e.message })); });
    return await over;
  } finally {
    ending = true;
    signal?.removeEventListener("abort", stop);
    end();
    await gone;
    // Codex keeps a copy of what it made, under the name of the conversation. This one was ours alone.
    if (/^[\w-]{8,}$/.test(thread ?? "")) fs.rmSync(path.join(home, "generated_images", thread), { recursive: true, force: true });
  }
}

// ---- its models ----

/** Ways to work that hand parts to helper agents or go on for hours, which a mate does not have. */
const NOT_EFFORT = ["ultra", "persistent"];
/** As models.cjs wants it, from Codex's list and the person's own settings, which say its default where they have one. */
function listed(rows, settings) {
  const shown = rows.filter((m) => m.id && !m.hidden), own = shown.find((m) => m.model === settings?.model) || shown.find((m) => m.isDefault);
  return shown.map((m) => {
    const efforts = (m.supportedReasoningEfforts || []).map((e) => e.reasoningEffort).filter((e) => e && !NOT_EFFORT.includes(e));
    const first = [m === own ? settings?.model_reasoning_effort : null, m.defaultReasoningEffort].find((e) => efforts.includes(e));
    const quick = (m.serviceTiers || []).find((t) => t.name === "Fast");
    return {
      id: m.id, name: m.displayName || m.id, ...(m === own ? { default: true } : {}), efforts: efforts.map(effort), ...(first ? { effort: first } : {}),
      ...(quick ? { fast: quick.description ? { note: quick.description } : {} } : {}), run: { id: m.model || m.id, about: m.description || "", ...(quick ? { tier: quick.id } : {}) },
    };
  });
}
async function models(signal) {
  return asks(signal, async (codex, hello, home) => {
    const rows = [], version = /^[^/]+\/(\d[\w.-]*)/.exec(hello?.userAgent || "")?.[1], bin = await find("codex");
    try {
      let cursor = null;
      do { const page = await codex.call("model/list", { cursor }); rows.push(...page.data); cursor = page.nextCursor; } while (cursor);
    } catch (e) { if (!tooOld(e)) throw e; } // nothing to choose from, and its mates run as they always did
    const read = await codex.call("config/read", { cwd: home }).catch(() => null);
    return { models: listed(rows, read?.config), ...(version ? { version } : {}), update: updating(bin, { npm: "@openai/codex", own: "codex update" }) };
  });
}

/** A conversation keeps what its last turn ran on, so normal speed is said as well: null. Nothing where nothing is known. */
const choice = ({ model, effort: hard, tier }) => (model ? { model, ...(hard ? { effort: hard } : {}), serviceTier: tier || null } : {});

/** Events as claude.cjs sends them, and as there a run without `tools` can only answer and is not kept. "session" also says in which Codex home the conversation is. */
function run({ cwd, prompt, system, session, on = {}, tools, onEvent }) {
  let child = null, ended = false, stopped = false, end = null, thread = null, lastError = "", stderr = "", write = null;
  const done = (ev) => { if (ended) return; ended = true; onEvent({ kind: "done", ...(stopped ? { stopped: true } : ev) }); };
  // "done" is told when the process has gone, so the next turn never shares the conversation with it.
  const finish = (ev) => { if (end) return; end = ev; if (!child) return done(ev); child.kill("SIGTERM"); setTimeout(() => { if (!ended) child.kill("SIGKILL"); }, 4000).unref(); };

  const note = ({ method, params: p = {} }) => {
    if (end) return;
    // The settings above should leave it nothing else to do. This looks at what it really does, in any
    // conversation it may have opened, and does not wait for it to end politely.
    const bad = /^item\/(started|completed)$/.test(method) ? wrong(p.item, !tools) : null;
    if (bad) { finish({ error: bad }); child.kill("SIGKILL"); return; }
    if (method === "account/rateLimits/updated" && ["codex", null, undefined].includes(p.rateLimits?.limitId)) { // another id is a model with limits of its own
      const said = used(p.rateLimits);
      if (said.windows.length) onEvent({ kind: "limits", ...said });
      return;
    }
    if ((p.threadId && thread && p.threadId !== thread)) return;
    const it = p.item;
    if (method === "thread/tokenUsage/updated") { const t = p.tokenUsage, used = t?.last?.totalTokens, of = t?.modelContextWindow; if (used > 0 && of > 0) onEvent({ kind: "context", used, of }); }
    else if (method === "item/completed" && it?.type === "agentMessage" && String(it.text || "").trim()) onEvent({ kind: "text", text: it.text.trim() });
    else if (method === "item/completed" && it?.type === "webSearch") onEvent({ kind: "step", text: it.query ? `Searched for "${it.query}"` : "Searched the web", doing: "Searching the web" });
    else if (method === "error" && !p.willRetry) lastError = String(p.error?.message || "");
    else if (method === "turn/completed") finish(p.turn?.status === "completed" ? {} : { error: String(p.turn?.error?.message || lastError || "Codex could not finish.") });
  };

  (async () => {
    const bin = await find("codex");
    if (!bin) return finish({ error: "Codex is not installed." });
    if (stopped) return finish({});
    const home = homeNow(), codex = start(bin, home, { cwd, config: config(tools), extra: tools ? { [TOKEN]: tools.token } : {}, on: (m) => (m.id !== undefined ? write(refusal(m)) : note(m)) });
    const { call } = codex;
    ({ child, write } = codex);
    child.stderr.on("data", (c) => { stderr = (stderr + c).slice(-4000); });
    child.on("error", (e) => done(end || { error: endedSo("Codex", stderr, e.message) }));
    child.on("close", (code, signal) => { if (!ended) done(end || { error: endedSo("Codex", stderr, signal || code) }); });

    await codex.hello();
    // The person's own MCP servers, as Codex itself reads them, are each switched off for a mate.
    const { config: theirs } = await call("config/read", { cwd });
    const off = Object.fromEntries(Object.keys(theirs?.mcp_servers || {}).filter((n) => !tools || n !== "mates").map((n) => [`mcp_servers.${n}.enabled`, false]));
    const params = { cwd, baseInstructions: system, ...(home === ours ? {} : { developerInstructions: NOT_YOURS }), config: off };
    let opened;
    if (session) {
      try { opened = await call("thread/resume", { ...params, threadId: session, excludeTurns: true }); } catch (e) { return finish({ error: e.message, gone: /no rollout|not found/i.test(e.message) }); }
    } else opened = await call("thread/start", { ...params, environments: [], ...(tools ? {} : { ephemeral: true }) });
    thread = opened.thread.id;
    onEvent({ kind: "session", id: thread, home });
    await call("turn/start", { threadId: thread, environments: [], ...choice(on), input: [{ type: "text", text: prompt, text_elements: [] }] });
  })().catch((e) => { if (e.message !== "Codex stopped.") finish({ error: e.message }); }); // that one "close" explains better
  return { stop() { stopped = true; finish({}); } };
}

/** Deletes conversations from Codex's own history. `list` is of what `run` told as "session"; answers with those still there. */
async function forget(list) {
  const bin = await find("codex"), left = [];
  if (!bin) return list;
  for (const home of new Set(list.map((c) => c.home || theirs()))) {
    if (!fs.existsSync(home)) continue; // gone, and they with it
    const codex = start(bin, home, { cwd: home }), timer = setTimeout(() => codex.child.kill("SIGKILL"), 20_000);
    const gone = new Promise((r) => { codex.child.once("close", r); codex.child.once("error", r); });
    for (const c of list.filter((x) => (x.home || theirs()) === home)) {
      try { await (codex.ready ||= codex.hello()); await codex.call("thread/delete", { threadId: c.id }); } catch (e) { if (!/no rollout|not found/i.test(e.message)) left.push(c); }
    }
    codex.child.kill("SIGTERM");
    await gone;
    clearTimeout(timer);
  }
  return left;
}

module.exports = { id: "codex", name: "Codex", installed: () => installed("codex"), status, limits, models, draws, picture, run, forget, config, wrong, useHome, homeNow };
