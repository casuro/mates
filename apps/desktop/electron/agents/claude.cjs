// Runs one turn of a mate on Claude Code, the copy installed and signed in on this computer, with the
// person's own Claude plan. The app never sees or stores a login. After Casuro Studio's runner.
//
// 1. Everything that would make it use an API key or another provider is removed from its environment.
// 2. Its first message must report that no key is in use. Anything else stops the turn.
// 3. It gets no shell, no file tools and no web reading of its own: only web search and the app's own
//    tools (tools.cjs), so that every page it opens goes through its browser and the checks there. The person's own Claude settings, instructions, hooks, skills and MCP servers are not
//    loaded, and a turn that would start with any other tool is stopped.

const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { find, installed, updating, pathFor, direct } = require("./find.cjs");
const { effort } = require("../models.cjs");
const { ended: endedSo } = require("./ended.cjs");

const STRIP = /^(ANTHROPIC_|CLAUDE|MCP_|AWS_BEARER_TOKEN_BEDROCK$)/;
const WEB = ["WebSearch"];
const DAY = 24 * 3600_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function env(bin) {
  const out = Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k)));
  out.PATH = pathFor(bin);
  if (process.env.CLAUDE_CONFIG_DIR) out.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR; // where they are signed in
  out.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1"; // a mate's memory is its notes, which its owner can read
  out.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  out.ENABLE_TOOL_SEARCH = "false"; // the app's tools are few: all of them are in view from the start
  // A step may wait on the person for as long as they need. Three separate limits would end or set
  // aside a call that says nothing for minutes.
  out.MCP_TOOL_TIMEOUT = String(DAY);
  out.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT = "0";
  out.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = "0";
  return direct(out);
}

/** { installed, ok, reason } */
async function status() {
  const bin = await find("claude");
  if (!bin) return { installed: false, ok: false, reason: "Claude Code is not installed." };
  return new Promise((resolve) => {
    execFile(bin, ["auth", "status"], { env: env(bin), timeout: 20_000 }, (_e, stdout) => {
      let s; try { s = JSON.parse(stdout); } catch { return resolve({ installed: true, ok: false, reason: "Claude Code did not answer." }); }
      if (!s.loggedIn) return resolve({ installed: true, ok: false, reason: "Claude Code is not signed in." });
      if (s.authMethod !== "claude.ai" || s.apiProvider !== "firstParty") return resolve({ installed: true, ok: false, reason: "Claude Code is signed in with a key, not a Claude plan." });
      resolve({ installed: true, ok: true });
    });
  });
}

/** `bare`: a run with no tools at all, of which nothing is kept. */
function args({ dir, session, on = {}, bare = false }) {
  return [
    "-p", "--output-format", "stream-json", "--verbose",
    ...(bare ? ["--tools", "", "--no-session-persistence"] : ["--tools", WEB.join(","), "--allowedTools", [...WEB, "mcp__mates"].join(","), "--mcp-config", path.join(dir, "tools.json")]),
    "--permission-mode", "dontAsk", // anything not named above is refused, never asked about
    "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-chrome",
    "--system-prompt-snapshot", "off", // the notes in the prompt change between turns
    "--system-prompt-file", path.join(dir, "system.md"),
    // Each only where Claude Code itself listed it (models.cjs): one too old for a flag would not start.
    ...(on.model ? ["--model", on.model] : []),
    ...(on.effort ? ["--effort", on.effort] : []),
    ...(on.fast ? ["--settings", FAST] : []),
    ...(session ? ["--resume", session] : []),
  ];
}
/** Why the turn may not go on, from Claude Code's first message; null when all is as it should be. */
function wrong(init, bare = false) {
  if (init.apiKeySource !== "none") return "Stopped: this would have used an API key, not your Claude plan.";
  const other = (init.tools || []).filter((t) => bare || (!WEB.includes(t) && !t.startsWith("mcp__mates__")));
  if (other.length) return `Stopped: Claude Code started with tools a mate may not have (${other.slice(0, 3).join(", ")}).`;
  return null;
}

// ---- what the plan has used ----

const PLANS = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise" };
const time = (ms) => (Number.isFinite(ms) && ms > 0 ? { resetsAt: ms } : {});
const LABELS = { session: "5h", weekly_all: "Weekly" };
/** From its answer to `get_usage`. A kind of limit this does not know is left out, not guessed at. */
function windows(limits) {
  return (limits?.limits || []).flatMap((l) => {
    const of = l.scope?.model?.display_name || l.scope?.surface?.display_name;
    const label = LABELS[l.kind] || (l.kind === "weekly_scoped" && of ? `Weekly ${of}` : null);
    return label && Number.isFinite(l.percent) ? [{ label, used: Math.min(100, Math.max(0, l.percent)), ...time(Date.parse(l.resets_at)) }] : [];
  });
}
/** From what it says by itself during a turn, where the share is a fraction and the time in seconds. */
function heard(info) {
  const label = { five_hour: "5h", seven_day: "Weekly" }[info?.rateLimitType];
  return label && Number.isFinite(info.utilization) ? [{ label, used: Math.min(100, Math.max(0, Math.round(info.utilization * 100))), ...time(info.resetsAt * 1000) }] : [];
}

/**
 * Its answer to one question on its control channel: { response } or { error, error_code }, or null when it did not
 * answer. It is started with nothing to do, so no turn begins, nothing is spent and no conversation is kept.
 * `signal` ends it.
 */
async function asks(request, signal, more = []) {
  const bin = await find("claude");
  if (!bin) throw new Error("Claude Code is not installed.");
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-chrome", ...more], { cwd: os.tmpdir(), env: env(bin), stdio: ["pipe", "pipe", "ignore"], signal, killSignal: "SIGKILL" });
    let buf = "", answer = null;
    child.stdin.on("error", () => { /* "close" says why */ });
    child.on("error", () => { if (child.pid === undefined) reject(new Error("Claude Code could not be started.")); }); // else ended by `signal`, and "close" follows
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.type === "control_response" && m.response?.request_id === "mates") { answer = m.response; child.stdin.end(); }
      }
    });
    child.on("close", () => resolve(answer));
    child.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "mates", request })}\n`);
  });
}

/** What the plan has used, as Claude Code itself says it: { plan?, windows }. Fails with a sentence for the person. */
async function limits(signal) {
  const answer = await asks({ subtype: "get_usage", skip_behaviors: true }, signal);
  if (answer?.subtype === "error" && /unsupported/i.test(`${answer.error_code} ${answer.error}`)) throw new Error("This version of Claude Code cannot say what is used. Update it to see that here.");
  const said = answer?.response;
  if (!said?.rate_limits) throw new Error("Claude did not answer. Try again in a minute.");
  return { plan: PLANS[said.subscription_type], windows: windows(said.rate_limits) };
}

// ---- its models ----

const FAST = '{"fastMode":true}';
const NEEDS = /Requires Claude Code v?(\d+(?:\.\d+)+)/i;
/** As models.cjs wants it, from the answer to `initialize`. */
function listed(said) {
  const rows = (said.models || []).filter((r) => r?.value), own = rows.find((r) => r.value === "default");
  // Asked with Fast switched on, it names what is in the way of it on this plan.
  const fast = !said.fast_mode_disabled_reason;
  const one = (r, { run = {}, ...more } = {}) => {
    const needs = [r.description, r.displayName, r.disabledReason].map((t) => NEEDS.exec(t || "")?.[1]).find(Boolean);
    return {
      id: r.value, name: r.displayName || r.value, ...more, ...(r.overflow ? { older: true } : {}),
      efforts: (r.supportedEffortLevels || []).map(effort),
      ...(fast && r.supportsFastMode ? { fast: { note: "Paid from usage credits, on top of your plan" } } : {}),
      ...(needs ? { needs } : {}),
      run: { ...run, about: r.description || "" },
    };
  };
  // "Default" is a row of its own beside the model it stands for: the two are one here.
  const same = own && rows.find((r) => r !== own && r.resolvedModel && r.resolvedModel === own.resolvedModel);
  const models = rows.filter((r) => r !== own).map((r) => one(r, r === same ? { default: true, run: { id: "default" } } : {}));
  if (own && !same) models.unshift(one({ ...own, displayName: String(own.description || "").split(" · ")[0] || own.displayName }, { default: true }));
  return { models, ...(said.claude_code_version ? { version: said.claude_code_version } : {}) };
}
async function models(signal) {
  const answer = await asks({ subtype: "initialize" }, signal, ["--settings", FAST]), bin = await find("claude");
  if (!answer) throw new Error("Claude Code did not answer.");
  // One too old to say has nothing to choose from, and its mates run as they always did.
  return { ...listed(answer.response || {}), update: updating(bin, { npm: "@anthropic-ai/claude-code", own: "claude update" }) };
}

/** How full the conversation is after its last answer: all that was read for it, and the answer itself. */
function context(message, models = {}) {
  const u = message?.usage, names = Object.keys(models), name = names.find((n) => n === message?.model || n.replace(/\[.*$/, "") === message?.model) || (names.length === 1 ? names[0] : null);
  const used = u ? ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"].reduce((n, k) => n + (u[k] || 0), 0) : 0, of = models[name]?.contextWindow;
  return used > 0 && of > 0 ? { used, of } : null;
}

/**
 * onEvent gets { kind: "session", id }, { kind: "text", text }, { kind: "step", text, doing }, { kind: "limits", windows } (as `limits`),
 * { kind: "context", used, of }: how full the conversation is, in tokens; and, once and last, when the process is gone, { kind: "done", error?, stopped?, gone? }; `gone` says the
 * conversation to resume is not there any more. `on` is what models.cjs
 * says the turn runs on. Without `tools` it can only answer, and its conversation is not kept (summaries.cjs). Returns { stop() }.
 */
function run({ cwd, prompt, system, session, on, tools, onEvent }) {
  let child = null, dir = null, ended = false, stopped = false;
  const finish = (ev) => {
    if (ended) return; ended = true;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    onEvent({ kind: "done", ...(stopped ? { stopped: true } : ev) });
  };
  (async () => {
    const bin = await find("claude");
    if (!bin) return finish({ error: "Claude Code is not installed." });
    if (stopped) return finish({});
    // In files only this person can read, not on the command line, which every program can list: the
    // instructions carry the mate's notes, and the tools this turn's token.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-"));
    fs.writeFileSync(path.join(dir, "system.md"), system, { mode: 0o600 });
    if (tools) fs.writeFileSync(path.join(dir, "tools.json"), JSON.stringify({ mcpServers: { mates: { type: "http", url: tools.url, headers: { Authorization: `Bearer ${tools.token}` }, timeout: DAY } } }), { mode: 0o600 });
    child = spawn(bin, args({ dir, session, on, bare: !tools }), { cwd, env: env(bin), stdio: ["pipe", "pipe", "pipe"] });
    let buf = "", stderr = "", checked = false, refused = false, result = null, latest = null;
    child.stdin.on("error", () => { /* "close" says why */ });
    child.stdin.end(prompt);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (refused) return; // written before it was killed: the reason stands
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.type === "system" && m.subtype === "init") {
          const error = wrong(m, !tools);
          if (error) { refused = true; result = { error }; child.kill("SIGKILL"); return; }
          checked = true;
          onEvent({ kind: "session", id: m.session_id });
        } else if (m.type === "assistant" && checked && m.message?.model !== "<synthetic>") { // synthetic: an error, which "result" repeats
          if (!m.parent_tool_use_id && m.message?.usage) latest = m.message;
          for (const c of m.message?.content || []) {
            if (c.type === "text" && c.text.trim()) onEvent({ kind: "text", text: c.text.trim() });
            if (c.type === "tool_use" && c.name === "WebSearch") onEvent({ kind: "step", text: `Searched for "${c.input?.query || ""}"`, doing: "Searching the web" });
          }
        } else if (m.type === "rate_limit_event") {
          const said = heard(m.rate_limit_info);
          if (said.length) onEvent({ kind: "limits", windows: said });
        } else if (m.type === "result") {
          const full = context(latest, m.modelUsage);
          if (full) onEvent({ kind: "context", ...full });
          result = m.is_error || !checked ? { error: String(m.result || m.errors?.join("\n") || "Claude Code could not finish.") } : {};
        }
      }
    });
    child.stderr.on("data", (c) => { stderr = (stderr + c).slice(-4000); });
    child.on("error", (e) => finish(stopped ? {} : { error: endedSo("Claude", stderr, e.message) }));
    child.on("close", (code, signal) => {
      if (ended || stopped) return finish({});
      const gone = session && !checked && /no conversation found/i.test(`${result?.error}\n${stderr}`);
      finish(gone ? { error: "The conversation is not there any more.", gone } : result || { error: endedSo("Claude", stderr, signal || code) });
    });
  })().catch((e) => finish({ error: e.message }));
  return { stop() { stopped = true; child?.kill("SIGTERM"); setTimeout(() => { if (!ended) child?.kill("SIGKILL"); }, 4000).unref(); } };
}

/**
 * Deletes conversations from Claude Code's own history: each is a file named by its id, and a folder of
 * that name for some. `list` is of what `run` told as "session"; answers with those still there.
 */
async function forget(list) {
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), left = [];
  const projects = fs.existsSync(path.join(home, "projects")) ? fs.readdirSync(path.join(home, "projects")) : [];
  for (const c of list) {
    if (!UUID.test(c.id)) { left.push(c); continue; }
    const places = [...projects.flatMap((p) => [path.join(home, "projects", p, `${c.id}.jsonl`), path.join(home, "projects", p, c.id)]), path.join(home, "file-history", c.id), path.join(home, "session-env", c.id), path.join(home, "debug", `${c.id}.txt`)];
    try { for (const f of places) fs.rmSync(f, { recursive: true, force: true }); } catch { left.push(c); }
  }
  return left;
}

module.exports = { id: "claude", name: "Claude", installed: () => installed("claude"), status, limits, models, run, forget, args, wrong, env };
