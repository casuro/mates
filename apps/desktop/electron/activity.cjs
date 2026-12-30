// What was done, newest first, as `ActivityRow` in src/types.ts: of the mates on this Mac, read from their
// chats, so there is nothing more to keep and what is cleared is gone; and of both homes as one list. No
// model is asked for any of it.

const PAGE = 30;
/** Notes that say a turn did not come to an end (engine.cjs). */
const CUT = /^(Stopped\.$|The app closed )/;

/** The first words of a text as one line, without the marks of its layout. */
function gist(text, most) {
  const lines = String(text || "").split("\n").map((l) => l.replace(/^\s*(#{1,6}|>|[-*]|\d+\.)\s+/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").trim()).filter((l) => l && !/^[|\-=:\s]+$/.test(l));
  const line = lines.join(" ").replace(/\s+/g, " ");
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
}

/** The turns of one chat. `working`: its last one is still under way. */
function turnsOf(mateId, items, working) {
  const turns = [];
  let turn = null;
  for (const i of items) {
    if (i.queued || i.kind === "job") continue;
    if (i.kind === "user" && !i.answer) {
      if (turn && !turn.last && !i.routine && !i.event) continue; // sent one after the other and read together
      turns.push(turn = { ask: i, said: "", error: "", cut: false, last: null });
      continue;
    }
    if (!turn) continue;
    if (i.kind === "note") { if (CUT.test(i.text)) { turn.cut = true; turn.last = i; } continue; }
    if (i.kind === "mate") turn.said = i.text;
    if (i.kind === "error") turn.error = i.text;
    turn.last = i;
  }
  if (working) turns.pop();
  return turns.filter((t) => t.last && !t.cut).map(({ ask, said, error, last }) => {
    const text = gist(error || said, 200);
    return { id: last.id, at: last.at, mateId, kind: error ? "error" : ask.routine ? "routine" : "done", title: ask.routine || gist(ask.event ? ask.text.split("\n")[0] : ask.text, 120), ...(text ? { text } : {}) };
  });
}

const newest = (a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
/** One page of `rows`. The cursor names the last row of the page before, so what comes in meanwhile moves nothing. */
function pageOf(rows, cursor, size = PAGE) {
  const from = cursor ? JSON.parse(cursor) : null;
  const rest = rows.filter((r) => !from || newest(from, r) < 0).sort(newest), page = rest.slice(0, size), last = page.at(-1);
  return { rows: page, cursor: rest.length > size ? JSON.stringify({ at: last.at, id: last.id }) : null };
}

/** What `promise` answers, or `otherwise()` when it fails or takes longer than `ms`. */
function within(promise, ms, otherwise) {
  let clock;
  return Promise.race([promise, new Promise((_, no) => { clock = setTimeout(no, ms, new Error("Too late.")); })]).catch(otherwise).finally(() => clearTimeout(clock));
}

/**
 * Both homes as one list. `homes()`: { mac, cloud }, each `{ get(cursor) }` that answers a page as above, or
 * null; `on` when there is something else than what was last answered. The cloud may take its time or not
 * answer: then the page goes without waiting, with what it last said, and `on` follows if that has changed.
 */
function createActivity({ homes, on, patience = 400, limit = 5000 }) {
  const none = { rows: [], cursor: null };
  const kept = new Map(); // cursor -> what of each home is still to come
  let count = 0, last = none, asked = 0;

  async function first(home, source) {
    if (home === "mac") return source.get();
    const mine = ++asked;
    let late = false;
    const coming = (async () => source.get())().then((page) => {
      if (mine !== asked) return last;
      const news = JSON.stringify(page) !== JSON.stringify(last);
      last = page;
      if (late && news) on();
      return page;
    });
    return within(coming, patience, () => { late = true; return last; });
  }

  return {
    async get(cursor) {
      const from = cursor ? kept.get(cursor) : { mac: { held: [] }, cloud: { held: [] } }; // `next` missing: from the beginning; null: at the end
      if (!from) return none; // of a run before this one
      const at = structuredClone(from), rows = [], sources = homes();
      const fill = async ([home, h]) => {
        while (!h.held.length && h.next !== null) {
          const source = sources[home];
          const page = !source ? none : h.next === undefined ? await first(home, source) : await within((async () => source.get(h.next))(), limit, () => none);
          h.held = [...page.rows];
          h.next = page.cursor;
        }
      };
      for (;;) {
        await Promise.all(Object.entries(at).map(fill));
        const [next] = Object.values(at).filter((h) => h.held.length).sort((a, b) => newest(a.held[0], b.held[0]));
        if (!next) return { rows, cursor: null };
        if (rows.length === PAGE) break;
        rows.push(next.held.shift());
      }
      const name = `p${++count}`;
      kept.set(name, at);
      if (kept.size > 50) kept.delete(kept.keys().next().value);
      return { rows, cursor: name };
    },
    /** Somebody else is signed in now, or nobody. */
    forget() { last = none; asked++; kept.clear(); on(); },
  };
}

module.exports = { createActivity, turnsOf, pageOf, gist, within };
