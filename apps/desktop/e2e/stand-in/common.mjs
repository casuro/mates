// What both stand-ins share: a client for the app's own tools, at the address and with the word the
// app gave, and the log the test reads.
import fs from "node:fs";
import path from "node:path";

export const DIR = process.env.E2E_DIR;
export const log = (o) => fs.appendFileSync(path.join(DIR, "calls.jsonl"), `${JSON.stringify({ at: Date.now(), ...o })}\n`);
export const plan = (name) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, "plans.json"), "utf8"))[name] || "ok"; } catch { return "ok"; } };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const sessions = {
  file: (id) => path.join(DIR, "sessions", id),
  has: (id) => fs.existsSync(sessions.file(id)),
  add: (id) => { fs.mkdirSync(path.join(DIR, "sessions"), { recursive: true }); fs.writeFileSync(sessions.file(id), ""); },
  remove: (id) => fs.rmSync(sessions.file(id), { force: true }),
};

export function mcp({ url, token }) {
  let next = 0;
  const post = (m) => fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", ...m }) });
  const call = async (method, params) => {
    const res = await post({ id: ++next, method, params }), said = await res.text();
    const m = JSON.parse(/^data: (.*)$/m.exec(said)?.[1] ?? said);
    if (m.error) throw new Error(m.error.message);
    return m.result;
  };
  return {
    async start() { await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stand-in", version: "0" } }); await post({ method: "notifications/initialized" }); return (await call("tools/list", {})).tools; },
    /** The text a tool answered, with { error } when it refused. */
    async tool(name, a = {}) {
      const r = await call("tools/call", { name, arguments: a }), text = (r.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      log({ tool: name, args: a, error: Boolean(r.isError), text: text.slice(0, 6000), pictures: (r.content || []).filter((c) => c.type === "image").length });
      return { text, error: Boolean(r.isError) };
    },
  };
}
/** Asked to sum up a chat, with no tools: which messages it was given, by the numbers in them. `sum` of plans.json: "fail", or how long it takes, in milliseconds. */
export async function sumUp(agent, { prompt, ...more }) {
  log({ sums: agent, prompt, ...more });
  const how = plan("sum"); if (how === "fail") throw new Error("You've hit your limit. Resets 6pm.");
  await sleep(Number(how) || 0);
  const all = [...prompt.matchAll(/#(\d+)#/g)].map((m) => Number(m[1])); return `Summed up: ${all[0]} to ${all.at(-1)}.`;
}
/** What was just asked, without the app's recap of the conversation and the time in front. */
export const asked = (prompt) => prompt.split("\nNow:\n\n").pop().replace(/^\[[^\]\n]+\]\n/, "");
