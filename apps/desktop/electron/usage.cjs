// What the plans that mates on this Mac spend have used, as `PlanUsage` in src/types.ts. Every number is
// one the person's own program told (agents/*.cjs `limits`), which asks no model anything and so spends
// nothing; the app reads no sign-in for it and asks no server itself. What is not known is left out.
//
//   agents    { claude: { limits, close }, codex, grok }   limits(signal) => { plan?, windows }, or fails in one sentence. An error's
//             `setup` says what the person has to do first
//   status()  { claude: { ok }, codex: { ok }, grok: { ok, setup? } }, or null while that is being looked up. One with a
//             `setup` has a row that says so, and no numbers
//   watched() whether anyone can see the numbers now
//   on        (rows) when they changed

const NAMES = { claude: "Claude", codex: "ChatGPT", grok: "Grok" };
const EVERY = 10 * 60_000, LIMIT = 20_000;
const SLOW = { grok: 60_000 }; // starts a service of its own for each answer: 3 to 14 s, and longer right after a sign-in
const AGAIN = 20_000; // a first answer of one of those that came too late is asked for once more, and only then is it an error
const SOON = 60_000; // turns can end one after the other: their readings are put together

/** The window closest to its limit. */
const closest = (windows) => windows.reduce((best, w, i) => (best < 0 || w.used > windows[best].used ? i : best), -1);

function createUsage({ agents, status, watched = () => true, on = () => {}, now = Date.now, limit = LIMIT, slow = SLOW, again = AGAIN, soon: gap = SOON }) {
  const last = {}; // id -> { plan?, windows, at?, error? }, or { setup }
  const wanted = new Set(), tried = {}, timers = {}, later = {};
  let loop = null, reading = null, timer = null, closed = false;

  const mine = () => Object.keys(NAMES).filter((id) => status()?.[id]?.ok);
  const list = () => Object.keys(NAMES).filter((id) => status()?.[id]?.ok || status()?.[id]?.setup).map((id) => {
    const { plan, windows = [], at, error, setup = status()[id].setup } = last[id] || {}, main = closest(windows);
    return { id, name: NAMES[id], ...(plan ? { plan } : {}), windows, ...(main < 0 ? {} : { main }), ...(at ? { at } : {}), ...(error ? { error } : {}), ...(setup ? { setup } : {}) };
  });

  async function one(id) {
    const stop = new AbortController(), clock = setTimeout(() => stop.abort(), slow[id] ?? limit), second = id in later;
    clearTimeout(later[id]);
    delete later[id];
    reading = { id, stop };
    tried[id] = now();
    try {
      const { plan, windows } = await agents[id].limits(stop.signal);
      last[id] = { plan, windows, at: now() };
    } catch (e) {
      if (!closed && id in slow && !last[id] && !second && stop.signal.aborted) { later[id] = setTimeout(() => void read([id]), again); later[id].unref?.(); }
      else if (!closed) last[id] = e.setup ? { setup: e.setup } : { ...last[id], error: e.message };
    } finally { clearTimeout(clock); reading = null; }
    if (!closed) on(list());
  }
  /** One program at a time. A reading that is asked for while it runs is that one. */
  function read(ids) {
    for (const id of ids) if (reading?.id !== id) wanted.add(id);
    if (closed || (!wanted.size && !loop)) return Promise.resolve();
    return (loop ??= (async () => {
      while (wanted.size && !closed) { const [id] = wanted; wanted.delete(id); if (mine().includes(id)) await one(id); else await null; }
      loop = null;
    })());
  }
  const old = (id) => (!last[id] && !(id in later)) || now() - (tried[id] || 0) > EVERY || (last[id]?.windows || []).some((w) => w.resetsAt <= now() && w.resetsAt > (tried[id] || 0));

  return {
    /** What is known, at once; news after it when that is old. A row with no numbers, no error and no `setup` is being read for the first time. */
    async get() { void read(mine().filter(old)); return list(); },
    async refresh() { await read(mine()); return list(); },
    /** Who is signed in was looked up. Another person's numbers must not outlive a sign-out. */
    signedIn() {
      for (const id of Object.keys({ ...last, ...later })) if (!mine().includes(id)) { delete last[id]; delete tried[id]; clearTimeout(later[id]); delete later[id]; }
      on(list());
      void read(mine().filter((id) => old(id) || last[id]?.setup));
    },
    /** Whether the plan is known to be used up now. A limit of one model alone does not count. */
    full: (id) => Boolean(last[id]?.windows?.some((w) => w.used >= 100 && !/^Weekly ./.test(w.label) && !(w.resetsAt <= now()))),
    /** A mate's turn on this plan has ended. */
    spent(id) {
      if (closed || timers[id]) return;
      const wait = Math.max(0, (tried[id] || 0) + gap - now());
      timers[id] = setTimeout(() => { delete timers[id]; void read([id]); }, wait);
      timers[id].unref?.();
    },
    /** What the program said of its limits during a turn: some of the windows, with the same labels. */
    heard(id, { plan, windows }) {
      if (closed || !mine().includes(id)) return;
      const had = last[id] || { windows: [], at: now() }, all = [...had.windows];
      for (const w of windows) {
        const i = all.findIndex((x) => x.label === w.label);
        // Within one window use only grows, so less of it is the older word, from a turn that began before.
        if (i >= 0 && w.used < all[i].used && !(w.resetsAt > (all[i].resetsAt || 0) + 60_000)) continue;
        if (i < 0) all.push(w); else all[i] = { ...all[i], ...w };
      }
      last[id] = { ...had, ...(plan ? { plan } : {}), windows: all };
      on(list());
    },
    start() { timer = setInterval(() => { if (watched()) void read(mine()); }, EVERY); timer.unref?.(); },
    async close() {
      closed = true;
      clearInterval(timer);
      [...Object.values(timers), ...Object.values(later)].forEach(clearTimeout);
      reading?.stop.abort();
      await loop;
    },
  };
}

module.exports = { createUsage };
