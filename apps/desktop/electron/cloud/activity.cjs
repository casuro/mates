// What was done in Mates Cloud, as `ActivityRow` in src/types.ts. The server keeps no such list, so it is read from the conversations this
// app follows anyway, a mate's and a builder's, as their turns end, and from an app's versions; what was read is kept, with what was last seen.

const { gist, pageOf } = require("../activity.cjs");
const { unpack } = require("./replies.cjs");

const MOST = 500; // rows kept for one organization

const wordsOf = (m) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n").trim();
const parse = (text) => { try { return JSON.parse(text) || {}; } catch { return {}; } };
const NO_ANSWER = new Set(["missed", "busy", "failed", "voicemail"]);

/** What a turn was about, by the message that began it; null: not something to list. A routine and a call reach a mate as signals (convex/mates/routines.ts, phone.ts). */
function about(m) {
  if (m.role === "user") { const text = gist(unpack(wordsOf(m)).text, 120); return { kind: "done", title: text || "A picture" }; }
  const is = m.signal?.attributes || {};
  if (is.occurrenceId) return { kind: "routine", title: gist(parse(wordsOf(m)).title, 120) || "A routine" };
  if (is.direction && is.outcome) {
    const { otherParty, summary } = parse(wordsOf(m)), who = is.role === "owner" ? "you" : otherParty || "someone";
    const title = is.direction === "outbound" ? (NO_ANSWER.has(is.outcome) ? `Called ${who}, no answer` : `Called ${who}`) : NO_ANSWER.has(is.outcome) ? `Missed a call from ${who}` : `Answered a call from ${who}`;
    return { kind: "call", title, text: gist(summary, 200) };
  }
  return null;
}

/**
 * The turns of a conversation that have ended, as rows. `spoken`: its messages without those that are not the person's (another channel's, the
 * builder's own pictures). One whose beginning is not loaded is left out, and so is one that was stopped, or was read together with the next.
 */
function turnsOf(rules, whose, messages, settlements, spoken) {
  const starts = new Map(), said = new Map();
  for (const m of messages) if (m.submissionId && m.role === "system" && !starts.has(m.submissionId)) { const is = about(m); if (is) starts.set(m.submissionId, is); }
  for (const m of spoken) if (m.submissionId && m.role === "user" && !starts.has(m.submissionId)) starts.set(m.submissionId, about(m));
  for (const m of messages) if (m.role === "assistant" && m.submissionId) { const text = m.parts.findLast((p) => p.type === "text" && p.text?.trim())?.text; if (text) said.set(m.submissionId, text); }
  return settlements.flatMap((s) => {
    const is = starts.get(s.submissionId), at = Date.parse(s.timestamp || "");
    if (!is || !at || s.outcome === "aborted") return [];
    if (s.outcome === "failed") return [{ id: `turn:${s.submissionId}`, at, ...whose, kind: "error", title: is.title, text: gist(rules.settlementReason(s.error), 200) || "It did not work." }];
    const text = is.text || gist(said.get(s.submissionId), 200);
    return text || is.kind !== "done" ? [{ id: `turn:${s.submissionId}`, at, ...whose, kind: is.kind, title: is.title, ...(text ? { text } : {}) }] : [];
  });
}

/**
 *   store     { read(), write(all) }: { [organization]: { filled, rows } }
 *   home      () => the open organization's id, or null;  there  (row) => whether its mate or app is still in the list
 *   fill      () => reads what was lately worked in, once, for an organization with nothing kept yet
 */
function createActivity({ rules, store, home, there, fill, on }) {
  let all = store.read(), ready = null;
  const upTo = new Map(); // mate or app -> its last turn that was looked at
  const mine = () => { const id = home(); return id ? (all[id] ??= { filled: false, rows: [] }) : null; };
  const seen = () => (mine()?.rows || []).filter(there);

  function add(rows) {
    const kept = mine();
    if (!kept) return;
    const known = new Set(kept.rows.map((r) => r.id)), fresh = rows.filter((r) => !known.has(r.id));
    if (!fresh.length) return;
    kept.rows = [...kept.rows, ...fresh].sort((a, b) => b.at - a.at).slice(0, MOST);
    store.write(all);
    on();
  }

  return {
    /** Newest first. What is not read yet comes as news. */
    async get(cursor) {
      const kept = mine();
      if (kept && !kept.filled && ready !== home()) {
        ready = home();
        void fill().then((done) => { if (done) { kept.filled = true; store.write(all); } else if (ready === home()) ready = null; });
      }
      return pageOf(seen(), cursor);
    },
    turns(whose, messages, settlements, spoken) {
      const id = whose.mateId || whose.appId, last = settlements.at(-1)?.submissionId;
      if (!last || upTo.get(id) === last) return; // read again and again while a reply arrives
      upTo.set(id, last);
      add(turnsOf(rules(), whose, messages, settlements, spoken));
    },
    /** The versions of an app that went live, or did not. */
    versions: (appId, releases) => add(releases.filter((r) => ["live", "superseded", "failed"].includes(r.status)).map((r) => ({
      id: `version:${r._id}`, appId, ...(r.status === "failed" ? { at: r.updatedAt, kind: "error", title: `Version ${r.number} could not be put live`, text: gist(r.error, 200) || "Publishing failed." }
        // One that was replaced says when that was, and not when it went live.
        : { at: r.status === "live" ? r.updatedAt : r.createdAt, kind: "app", title: `Published version ${r.number}` }),
    }))),
    forget() { all = {}; ready = null; upTo.clear(); },
  };
}

module.exports = { createActivity };
