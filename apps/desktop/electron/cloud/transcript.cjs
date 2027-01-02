// A conversation on the server, a mate's or an app builder's, as the chat items this app draws. The rules (which messages belong here, what an edit
// replaces, what each step is called) are the web's and the iPhone's own, handed in as `rules`; this only turns them into items.

/** A tool with no words of its own: "web_search" is "Web search". A plugin's carries its plumbing in its name. */
function humanize(name) {
  const words = String(name).replace(/^mcp[_-]+/i, "").replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Working";
}

/** The projects, the agents outside Casuro and the lessons: those that can be turned down with a sentence. [at it, done, what it was about] */
const BOARD = {
  project_list: ["Looking at your projects", "Looked at your projects"],
  board_list: ["Looking at the board", "Looked at the board", (a) => a.project],
  board_add_card: ["Adding a card", "Added a card", (a) => a.title],
  board_update_card: ["Updating a card", "Updated a card"],
  lesson_list: ["Looking at your lessons", "Looked at your lessons"],
  lesson_read: ["Reading a lesson", "Read a lesson"],
  lesson_write: ["Writing a lesson", "Wrote a lesson", (a) => a.title],
  share_copy_read: ["Looking at its copy to share", "Looked at its copy to share"],
  share_copy_write: ["Preparing a copy to share", "Prepared a copy to share"],
  ask_outside_agent: ["Asking", "Asked", (a) => a.agent],
};
const record = (v) => { if (typeof v === "string") try { v = JSON.parse(v); } catch { return null; } return v && typeof v === "object" && !Array.isArray(v) ? v : null; };
/** A tool's own answer, out of what it is handed over in. */
const answerOf = (v) => { const outer = record(v); return outer && "output" in outer ? outer.output : v; };
/** The approval a mate asked for with this step, to give a task to an outside agent. Read from the tool's answer, never from what the model wrote. */
function askOf(part) {
  const id = part.type === "dynamic-tool" && part.toolName === "ask_outside_agent" ? record(answerOf(part.output))?.approvalId : null;
  return typeof id === "string" && id ? id : null;
}
/** Every such approval in these messages, in order. */
const asksIn = (messages) => [...new Set(messages.flatMap((m) => (m.role === "assistant" ? m.parts.flatMap((p) => askOf(p) ?? []) : [])))];

/** It failed, or was turned down with a sentence. */
const refused = (part) => { const said = answerOf(part.result); return part.isError || (typeof said === "string" && /^Not (done|asked):/.test(said)); };
function boardStep([running, done, about = () => ""], part) {
  const what = about(part.args || {}), detail = typeof what === "string" ? what.replace(/\s+/g, " ").trim() : "", no = refused(part);
  const words = part.result === undefined ? running : done;
  return `${words}${detail ? (words.includes(" ") ? `: ${detail}` : ` ${detail}`) : words.includes(" ") ? "" : " an agent"}${no ? " (failed)" : ""}`;
}

function stepText(rules, part) {
  const args = part.args || {};
  if (Object.hasOwn(BOARD, part.toolName)) return boardStep(BOARD[part.toolName], part);
  if (part.toolName === "task") return `Helper: ${[args.description, args.label, args.agent].find((v) => typeof v === "string" && v.trim())?.trim() || "at work"}`;
  const words = rules.isMateTool(part.toolName) ? rules.MATE_TOOL_LABELS[part.toolName] : { running: humanize(part.toolName), done: humanize(part.toolName) };
  const detail = rules.mateToolDetail(part.toolName, args);
  return `${part.result === undefined ? words.running : words.done}${detail ? `: ${detail}` : ""}${part.isError ? " (failed)" : ""}`;
}

/**
 * `tidy` leaves out of the messages what is not said here, `leadKey` names who answers and `step` puts one of its steps into words. `aliases`: a message's submission -> the id it was first shown under here, so what the person sent does not appear twice.
 * `job`: what is known of a task by its approval, which is then shown under the message that asked for it, once.
 * A step about an app carries its id (`app`), which the window draws as a card, and one that made the mate's copy ready says `share`, for a button.
 * Every item's `at` is later than the one before it, since that is what the window sorts by.
 */
function toItems(rules, messages, settlements, { showWork = false, busy = false, aliases = new Map(), tidy = (list) => rules.applyEdits(rules.withoutOtherChannels(list)), leadKey = "mate", step = (part) => stepText(rules, part), job } = {}) {
  const here = tidy(messages), spoken = rules.spokenTurns(here);
  const { list } = rules.projectAgentTranscript(showWork ? here : rules.answersOnly(here), {
    leadKey, includeToolCalls: true, visibleOnly: false, leadWorking: busy, deliveryPart: "delivery", workHidden: !showWork,
    dataFor: (agent, { message }) => ({ agent, message }),
  });
  const byId = new Map(here.map((m) => [m.id, m])), texts = new Map();
  const rows = [];
  for (const shown of list) {
    const parts = typeof shown.content === "string" ? [{ type: "text", text: shown.content }] : shown.content;
    const from = shown.role === "user" ? byId.get(shown.id) : parts.find((p) => p.type === "data-agent")?.data.message;
    if (!from) continue;
    const row = (id, kind, text, app, share) => rows.push({ sub: from.submissionId, from: from.id, item: { id, at: Date.parse(from.timestamp || "") || 0, kind, text, ...(app ? { app } : {}), ...(share ? { share: true } : {}) } });
    if (shown.role === "user") {
      if (spoken.has(shown.id)) continue; // said in a call: only its answer is kept in the chat
      const text = parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n").trim(), pictures = parts.filter((p) => p.type === "image").length;
      if (text || pictures) row(aliases.get(from.submissionId) || from.id, "user", text || (pictures === 1 ? "Sent a picture" : `Sent ${pictures} pictures`));
      continue;
    }
    for (const part of parts) {
      if (part.type === "text" && part.text.trim()) {
        // Numbered within its message: an answer that grows, or replaces an earlier note, stays the same item.
        const n = texts.get(from.id) || 0;
        texts.set(from.id, n + 1);
        row(`${from.id}:${n}`, "mate", part.text);
      } else if (part.type === "tool-call") row(part.toolCallId, "step", step(part), rules.appOfToolCall(part.toolName, part.result), rules.preparedCopyAt([{ role: "assistant", content: [part] }]) === 0);
    }
  }
  const placed = new Set();
  for (const [n, m] of job ? here.entries() : []) for (const id of asksIn([m])) {
    const known = placed.has(id) ? null : job(id);
    placed.add(id);
    if (!known) continue;
    // Nothing of the message may be shown: then under what came before it.
    const near = new Set([m.id]);
    let at = rows.findLastIndex((r) => near.has(r.from));
    if (at < 0) { for (const x of here.slice(0, n)) near.add(x.id); at = rows.findLastIndex((r) => near.has(r.from)); }
    rows.splice(at + 1, 0, { sub: m.submissionId, from: m.id, item: { id: `job:${id}`, at: Date.parse(m.timestamp || "") || 0, kind: "job", text: known.title, job: known } });
  }
  for (const s of settlements) {
    if (s.outcome === "completed") continue;
    const after = rows.findLastIndex((r) => r.sub === s.submissionId);
    if (after < 0) continue; // in a part of the conversation that is not loaded, or not shown here
    const reason = rules.settlementReason(s.error);
    rows.splice(after + 1, 0, { sub: s.submissionId, item: { id: `end:${s.submissionId}`, at: Date.parse(s.timestamp || "") || 0, ...(s.outcome === "aborted" ? { kind: "note", text: "Stopped." } : { kind: "error", text: reason ? `${reason}.` : "This did not work. Try again." }) } });
  }
  let last = 0;
  return rows.map(({ item }) => { last = Math.max(item.at, last + 0.001); return { ...item, at: last }; });
}

module.exports = { toItems, asksIn };
