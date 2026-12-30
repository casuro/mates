// What the person has used of their credits, in the shape of `PlanUsage` in src/types.ts. Every member has a wallet of their own, so
// this is the person's, whatever their role: the figures at the top of the web app's Settings > Usage (usage/my-usage.tsx).
//
// The server reads through a whole period's calls to answer, so it is asked when the numbers are looked at and not followed live.
// What the person's agents outside Casuro were sent this week comes with it, one row for each kind that is connected. A server from
// before that count has no such rows.
// What is left is known live from elsewhere (mates/index.ts spendStanding), and moves the last answer along until the next.

const FRESH = 60_000;
const OUTSIDE = { grok_bot: { id: "grok", name: "Grok" }, dots: { id: "dots", name: "Dots" }, muse: { id: "muse", name: "Muse" } };
/** Monday, 0:00, where this Mac is. */
function weekOf(now) { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); }
const WORDS = "Your credits could not be read. Try again.";
/** Used of what there is, 0-100, not rounded: the server's own figure is, and says 0 for the first credits spent. `otherwise`: there is nothing at all. */
const shareOf = (used, left, otherwise = 0) => (used + left > 0 ? Math.min(100, (used / (used + left)) * 100) : otherwise);

/**
 *   api      the server's functions; ask  as in index.cjs
 *   home     () => the open organization, or null
 *   ready    () => whether the server can be asked now. Until then the row is without numbers, which is no failure
 *   last     { get(), set(reading) }: the last reading, kept with everything last seen
 *   counts   () => whether credits are counted there: not on a server of the person's own, which then has no row for them
 *   on       (list) when the numbers changed
 */
function createUsage({ api, ask, home, ready, last, on, appUrl, name, counts = () => true, now = Date.now }) {
  let asking = null, error = null, wanted = false, sent = null; // `wanted`: the numbers have been looked at. `sent`: { since, agents: [{ kind, tasks }] }

  function row() {
    const r = last.get();
    return {
      id: "cloud", name: name(), url: `${appUrl()}/settings/usage`,
      ...(r?.plan ? { plan: r.plan } : {}),
      // Without a cap there is no share to show, and none is made up.
      windows: r && r.of !== null ? [{ label: "Billing period", used: r.share, ...(r.resetsAt ? { resetsAt: r.resetsAt } : {}) }] : [],
      ...(r && r.of !== null ? { main: 0, credits: { left: Math.max(0, Math.floor(r.left)), of: Math.round(r.of), ...(r.resetsAt ? { resetsAt: r.resetsAt } : {}) } } : {}),
      ...(r ? { at: r.at } : {}),
      ...(error ? { error } : {}),
    };
  }
  const outside = () => (sent?.since === weekOf(now()) ? Object.entries(OUTSIDE).flatMap(([kind, named]) => { const own = sent.agents.filter((a) => a.kind === kind); return own.length ? [{ ...named, windows: [], tasks: own.reduce((n, a) => n + a.tasks, 0) }] : []; }) : []);
  const list = () => (home() ? [...(counts() ? [row()] : []), ...outside()] : []);

  function refresh() {
    const organizationId = home();
    wanted = true;
    if (!organizationId || !ready()) return Promise.resolve(list());
    if (asking?.of !== organizationId) {
      const mine = { of: organizationId };
      mine.done = (async () => {
        const read = (fn, more) => ask("query", fn, { organizationId, ...more }, WORDS), since = weekOf(now());
        try {
          const counted = counts(), [status, all, agents] = await Promise.all([counted && read(api().billing.queries.getBillingStatus), counted && read(api().billing.creditOps.wallets), read(api().mates.outsideSettings.sentSince, { since }).catch(() => null)]);
          const own = all?.wallets.find((w) => w.isYou);
          if (home() !== organizationId) return;
          if (Array.isArray(agents)) sent = { since, agents };
          if (!counted) return;
          if (!own) throw new Error(WORDS);
          const left = own.available === null ? null : Math.max(0, own.available);
          last.set({ plan: status?.planName || null, left, of: left === null ? null : own.used + left, share: left === null ? 0 : shareOf(own.used, left, own.percentUsed), resetsAt: all.period?.end || null, at: now() });
          error = null;
        } catch (e) { if (home() === organizationId) error = e.message; } finally { if (asking === mine) asking = null; }
        on(list());
      })();
      asking = mine;
    }
    return asking.done.then(list);
  }

  return {
    refresh,
    /** The last numbers at once, and newer ones after them when these are not of this minute. */
    async get() {
      wanted = true;
      const r = last.get();
      if (!r) return refresh();
      if (now() - r.at > FRESH) void refresh();
      return list();
    },
    /** The server can be asked, or is asked about another organization: `anew` after a lost connection, when even a fresh reading may be old. */
    connected(anew) {
      const r = last.get();
      if (wanted && (anew || !r || error || now() - r.at > FRESH)) void refresh();
    },
    /** What is left, as the server has just said. More than there was means a new period or a gift: that is read again. */
    left(available) {
      const r = last.get();
      if (!r || r.of === null || typeof available !== "number" || available === r.left) return;
      if (available > r.of) { void refresh(); return; }
      const left = Math.max(0, available);
      last.set({ ...r, left, share: shareOf(r.of - left, left) });
      on(list());
    },
    forget() { asking = null; error = null; sent = null; },
  };
}

module.exports = { createUsage, shareOf, weekOf };
