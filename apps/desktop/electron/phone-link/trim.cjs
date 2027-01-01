// What a phone gets of a mate, a chat and a need: the fields of protocol.ts and nothing beside them, so that a field added to the window's own
// `State` one day does not leave the Mac by itself. Pure.

const { modelOf } = require("./runs.cjs");

const LINE = 200, TEXT = 500_000, REPLY = 2000, FIELD = 50_000, NEEDS = 100;
/** What of a chat goes in one answer, in characters: at three bytes each it is still under MAX_FRAME. */
const PAGE = 2_000_000;

const str = (v, most) => { const text = String(v ?? ""); return text.length > most ? `${text.slice(0, most)}…` : text; };
const orNull = (v) => (typeof v === "number" ? v : null);

/** One line of what was said: Markdown marks off, whitespace folded, cut at a word (`preview` in apps/web/convex/mates/push.ts). */
function preview(text, most = LINE) {
  const line = String(text ?? "").slice(0, 20_000).replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_#>]/g, "").replace(/\s+/g, " ").trim();
  if (line.length <= most) return line;
  const cut = line.slice(0, most);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), most - 20)).trimEnd()}…`;
}

/** Whether a mate of the window's `State` has a side on this Mac: only those are there for a phone. */
const isHere = (m) => Boolean(m?.sides?.includes("mac"));

/** The mate's own `problem` names a file and its folder, which is for the Mac's window. `agents`: `State.agents`. */
function problemOf(m, agents) {
  if (m.problem) return "Something of this mate could not be opened. Look at it on your Mac.";
  if (m.held) return "This mate was in the middle of something when its server went out of reach. Wait until that is back, or go on at your Mac.";
  const agent = m.home === "mac" ? agents?.[m.agent] : null;
  return agent && !agent.ok ? str(agent.reason || "This mate's plan on your Mac needs a look.", LINE) : null;
}
/** Its folder, where photos go, is on this Mac: one that is answered elsewhere now cannot see them. */
const takesPhotos = (m) => m.home === "mac" && !m.problem && !m.held;
/** `photos` and `model` say what this Mac can do for it, beyond what the first phones knew: a phone offers neither without them. */
const mateOf = (m, { agents, last, photos, model } = {}) => ({
  id: m.id, name: str(m.name, LINE), job: str(m.job, 4000), face: str(m.face, 80), status: m.status, doing: m.doing ? str(m.doing, LINE) : null, since: orNull(m.since),
  unread: Boolean(m.unread), problem: problemOf(m, agents), last: last ?? null, ...(photos ? { photos: true } : {}), ...(model ? { model } : {}),
});

const KINDS = ["user", "mate", "step", "error", "note", "job"];
/** null: not for a phone. An event is for the mate alone (`Item.event`). */
function itemOf(i) {
  if (!i || i.event || !KINDS.includes(i.kind)) return null;
  return {
    id: String(i.id), at: Number(i.at), kind: i.kind, text: str(i.text, TEXT), ...(i.queued ? { queued: true } : {}), ...(i.routine ? { routine: str(i.routine, LINE) } : {}),
    ...(i.reply ? { reply: { id: String(i.reply.id ?? ""), kind: i.reply.kind === "mate" ? "mate" : "user", text: str(i.reply.text, REPLY) } } : {}),
  };
}
const size = (i) => i.text.length + (i.reply?.text.length ?? 0) + 200;
/** The newest that go in one answer, the oldest first. `more`: some were left out before them. */
function pageOf(items, most = PAGE) {
  let from = items.length, left = most;
  while (from > 0 && (left -= size(items[from - 1])) >= 0) from--;
  if (from === items.length && from) from--; // one alone always goes
  return { items: items.slice(from), more: from > 0 };
}

const needOf = (n) => ({
  id: String(n.id), mateId: n.mateId, at: Number(n.at), kind: n.kind, title: str(n.title, FIELD), ...(n.site ? { site: str(n.site, LINE) } : {}), ...(n.why ? { why: str(n.why, FIELD) } : {}),
  ...(n.always ? { always: str(n.always, LINE) } : n.always === null ? { always: null } : {}),
  ...(n.fields?.length ? { fields: n.fields.slice(0, 50).map((f) => ({ label: str(f.label, LINE), value: str(f.value, FIELD) })) } : {}), ...(n.choices?.length ? { choices: n.choices.slice(0, 50).map((c) => str(c, 2000)) } : {}),
});

/** `now`: the window's `State`. `lastOf`: (mate id) => { text, at } or null. */
function stateOf(now, mac, lastOf = () => null, photos = false) {
  const here = now.mates.filter(isHere), ids = new Set(here.map((m) => m.id));
  return { mac: str(mac, 60), mates: here.map((m) => mateOf(m, { agents: now.agents, last: lastOf(m.id), photos: photos && takesPhotos(m), model: modelOf(m, now) })), needs: now.needs.filter((n) => ids.has(n.mateId)).slice(0, NEEDS).map(needOf) };
}

/** A message with photos (`withPhotos` of protocol.ts) in one line, without their names. */
const PHOTOS = /(?:^|\n\n)Photos? in your folder: (Photos\/[\w-]+\.jpg(?:, Photos\/[\w-]+\.jpg)*)$/;
const lineOf = (i) => { const found = i.kind === "user" && PHOTOS.exec(i.text); return found ? preview(i.text.slice(0, found.index)) || (found[1].includes(",") ? "Photos" : "Photo") : preview(i.text); };

/** The last thing said, as `last` has it; null for an item that nobody said. A routine's task was not said just now. */
const saidIn = (i) => (i && !i.event && !i.routine && (i.kind === "user" || i.kind === "mate") && String(i.text).trim() ? { text: lineOf(i), at: Number(i.at) } : null);

module.exports = { isHere, itemOf, needOf, pageOf, preview, saidIn, stateOf, takesPhotos };
