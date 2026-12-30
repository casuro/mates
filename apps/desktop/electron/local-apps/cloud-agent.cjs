// The third thing an app's builder on this Mac may run on: a model of Mates Cloud, paid with credits. The work stays here, with
// the same words and tools as on Claude Code or Codex, and only the model is asked for elsewhere: at Wingmate's address
// (apps/web/convex/mates/mac.ts), which speaks OpenAI chat completions. So this file is the loop those two programs have
// inside: ask, run the tools that were called, ask again. No Electron here; tests give it a stand-in for the server.
//
// createCloudAgent({ open, fetch?, now?, pause? }) -> { run, forget }, as agents/*.cjs have them
//   open({ model, effort, task })   cloud/index.cjs openBuilder: { baseUrl, token, name, runs, contextLength?, expiresAt }, for one turn.
//                                   What it throws is for the person, with `code: "credits"` when there are none
// A conversation is <cwd>/cloud-<id>.json. It is written after each round, so what was done is known also after a quit.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeFile } = require("../store.cjs");

const ROUNDS = 200; // of one turn: more is a loop
const BUDGET = 160_000, WINDOW = 128_000; // tokens: what is sent at most, as the cloud's builder has it; and a model's when nobody says
const FRESH = 0.6; // of what may be sent: a conversation this full is not gone on with, and the chat is told in words instead
const KEEP = 12; // the latest answers of tools, which stay whole when it gets full within a turn
const TRIES = 3, SOON = 5 * 60_000;
const CUT = "(Left out to save room. Run the tool again if you need it.)", SEEN = "(Pictures you have looked at. Look again if you need them.)";

const fileOf = (home, id) => { if (!/^[\w-]{1,64}$/.test(String(id))) throw new Error("There is no such conversation."); return path.join(home, `cloud-${id}.json`); };
const read = (home, id) => { try { const v = JSON.parse(fs.readFileSync(fileOf(home, id), "utf8")); return Array.isArray(v?.messages) ? v : null; } catch { return null; } };
/** What went wrong, in words trouble.cjs knows. `again`: it may go better a moment later. */
const failed = (message, more) => Object.assign(new Error(message), more);

/** The lines of a stream of server events, each as what it holds. */
async function* events(body) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const piece of body) {
    const lines = (rest + decoder.decode(piece, { stream: true })).split("\n");
    rest = lines.pop();
    for (const l of lines) if (l.startsWith("data: {")) { let e; try { e = JSON.parse(l.slice(6)); } catch { continue; } yield e; }
  }
}

/** One answer, put together from its pieces: { message, usage, cut }. */
async function answerOf(body) {
  let content = "", usage = null, end = null;
  const calls = [], thoughts = [];
  for await (const e of events(body)) {
    if (e.error) throw failed("Mates is overloaded", { again: true });
    usage = e.usage ?? usage;
    const [choice] = e.choices ?? [], delta = choice?.delta;
    end = choice?.finish_reason ?? end;
    if (delta?.content) content += delta.content;
    for (const t of delta?.reasoning_details ?? []) {
      const last = thoughts.at(-1);
      // Text comes in pieces of one block; what is signed or sealed is a block as it is.
      if (last && last.type === t.type && last.index === t.index && typeof last.text === "string" && typeof t.text === "string") Object.assign(last, t, { text: last.text + t.text, ...(t.signature || last.signature ? { signature: t.signature || last.signature } : {}) });
      else if (last && last.type === "reasoning.text" && last.index === t.index && t.signature && !t.text) last.signature = t.signature;
      else thoughts.push({ ...t });
    }
    for (const c of delta?.tool_calls ?? []) {
      const at = calls[c.index ?? 0] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
      if (c.id) at.id = c.id;
      if (c.function?.name) at.function.name ||= c.function.name;
      at.function.arguments += c.function?.arguments ?? "";
    }
  }
  if (!end && !usage) throw failed("stream disconnected", { again: true });
  const made = calls.filter((c) => c?.function.name).map((c) => ({ ...c, id: c.id || crypto.randomUUID() }));
  return { message: { role: "assistant", content, ...(made.length ? { tool_calls: made } : {}), ...(thoughts.length ? { reasoning_details: thoughts } : {}) }, usage, cut: end === "length" };
}

/** The tools of this turn, through the same door Claude Code and Codex go through. */
function toolsOf({ url, token }, fetch, signal) {
  let n = 0;
  const call = async (method, params) => {
    const res = await fetch(url, { method: "POST", signal, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) });
    const said = await res.text(), at = said.lastIndexOf("\ndata: "), answer = JSON.parse(at < 0 ? said : said.slice(at + 7));
    if (answer.error) throw new Error(answer.error.message);
    return answer.result;
  };
  return {
    list: async () => (await call("tools/list", {})).tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    call: (name, args) => call("tools/call", { name, arguments: args }),
  };
}

const isPictures = (m) => m.role === "user" && Array.isArray(m.content);
/** What is kept of a turn that is over: no pictures, and none of its thinking, which another model could not read. */
const settled = (messages) => messages.map(({ reasoning_details: _, ...m }) => (isPictures(m) ? { role: "user", content: SEEN } : m));
/** Every call has its answer, or the next request would be refused. */
function closed(messages, words) {
  const answered = new Set(messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id)), at = messages.findLastIndex((m) => m.role === "assistant");
  const open = (messages[at]?.tool_calls ?? []).filter((c) => !answered.has(c.id));
  return open.length ? [...messages, ...open.map((c) => ({ role: "tool", tool_call_id: c.id, content: words }))] : messages;
}
/** Less of what tools said long ago, when the conversation gets full in the middle of a turn. */
function lighter(messages) {
  const old = new Set(messages.filter((m) => m.role === "tool" || isPictures(m)).slice(0, -KEEP));
  return messages.map((m) => (!old.has(m) ? m : isPictures(m) ? { role: "user", content: SEEN } : m.content.length > 400 ? { ...m, content: CUT } : m));
}

function createCloudAgent({ open, fetch = globalThis.fetch, now = Date.now, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  function run({ cwd, prompt, system, session, on = {}, tools: door, onEvent }) {
    const gone = new AbortController(), { signal } = gone;
    let stopped = false;

    async function work() {
      const before = session ? read(cwd, session) : null;
      if (session && (!before || before.full)) return { gone: true, error: "The conversation is over." };
      const id = before ? session : crypto.randomUUID(), tools = toolsOf(door, fetch, signal), task = prompt.slice(-4000);
      let messages = [...(before?.messages ?? []), { role: "user", content: prompt }], known = false, access = await open({ model: on.model, effort: on.effort, task }), said = "";
      const most = () => Math.min(BUDGET, (access.contextLength || WINDOW) * 0.8);
      const keep = (list, used = 0) => writeFile(fileOf(cwd, id), JSON.stringify({ messages: settled(list), ...(used > most() * FRESH ? { full: true } : {}) }));
      async function renew() {
        const was = access.runs;
        access = await open({ model: on.model, effort: on.effort, task });
        if (access.runs !== was) messages = messages.map(({ reasoning_details: _, ...m }) => m);
      }
      const offered = await tools.list();

      async function ask() {
        for (let n = 1; ; n++) try {
          if (access.expiresAt - now() < SOON) await renew();
          let res;
          try {
            res = await fetch(`${access.baseUrl}/chat/completions`, { method: "POST", signal, headers: { authorization: `Bearer ${access.token}`, "content-type": "application/json" }, body: JSON.stringify({ model: access.name, stream: true, tools: offered, messages: [{ role: "system", content: system }, ...messages] }) });
            if (res.ok) return await answerOf(res.body);
          } catch (e) { if (signal.aborted || e.again) throw e; throw failed("Unable to connect", { again: true }); }
          const why = (await res.json().catch(() => null))?.error?.message || "";
          if (res.status === 402) throw failed(why || "Out of credits", { code: "credits" });
          if (res.status === 401) { await renew(); throw failed("Mates: 401", { again: true }); }
          throw failed(`Mates: ${res.status} ${why}`, { again: res.status === 429 || res.status >= 500 });
        } catch (e) {
          if (signal.aborted || !e.again || n >= TRIES) throw e;
          await pause(1500 * n ** 2);
          if (signal.aborted) throw e;
        }
      }

      let used = 0;
      try {
        for (let round = 0; round < ROUNDS; round++) {
          const { message, usage, cut } = await ask();
          if (!known) { known = true; onEvent({ kind: "session", id, home: cwd }); } // from here on it knows what it was told
          messages.push(message);
          used = (usage?.prompt_tokens || 0) + (usage?.completion_tokens || 0) || used;
          if (used) onEvent({ kind: "context", used, of: most() });
          if (message.content.trim()) { said = message.content.trim(); onEvent({ kind: "text", text: said }); }
          if (!message.tool_calls) return !said ? { error: "It gave no answer." } : cut ? { error: "Its answer was cut off." } : {};
          const shots = [];
          for (const c of message.tool_calls) {
            let args, answer;
            try { args = JSON.parse(c.function.arguments || "{}"); } catch { /* said below */ }
            if (!args) answer = [{ type: "text", text: cut ? "Your call was cut off: it was too long. Write less at once, such as with edit_file." : "The arguments were not JSON." }];
            else { const r = await tools.call(c.function.name, args); answer = r.isError ? [{ type: "text", text: "Error: " }, ...r.content] : r.content; }
            messages.push({ role: "tool", tool_call_id: c.id, content: answer.filter((p) => p.type === "text").map((p) => p.text).join("") || "Done." });
            shots.push(...answer.filter((p) => p.type === "image").map((p) => ({ type: "image_url", image_url: { url: `data:${p.mimeType};base64,${p.data}` } })));
          }
          // The answer of a tool is words alone; its pictures come right after all of them.
          if (shots.length) messages.push({ role: "user", content: [{ type: "text", text: "The pictures of the page you looked at:" }, ...shots] });
          if (used > most()) messages = lighter(messages);
          keep(messages, used);
        }
        return { error: "It took too many steps." };
      } finally { if (known) keep(closed(messages, "Stopped before it was done."), used); }
    }

    work().catch((e) => ({ error: e.code === "credits" ? `Out of credits: ${e.message}` : e.message })).then((end) => onEvent({ kind: "done", ...(stopped ? { stopped: true } : end) }));
    return { stop() { stopped = true; gone.abort(); } };
  }

  /** What could not be deleted, which is nothing: a file that is not there is gone. */
  async function forget(list) { for (const c of list) if (c.home) fs.rmSync(fileOf(c.home, c.id), { force: true }); return []; }

  return { run, forget };
}

module.exports = { createCloudAgent };
