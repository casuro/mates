// The notifications of this Mac: which are shown, and when. main.cjs says what happened, in the ids the window has.

const HOLD = 3000; // mates that finish together are told in one
const LATE = 60_000; // what ended longer ago than this ended while the app was closed or the Mac asleep
const LATE_HOLD = 5000, LATE_MOST = 30_000; // the chats are read one after the other then
const MODES = ["all", "needs", "off"];

const some = (names) => (names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));

/** Several that ended, in one: { title, body }. */
function together(list) {
  const failed = list.filter((n) => n.kind === "failed").length, done = list.length - failed;
  const kind = list.every((n) => n.app) ? " apps" : list.some((n) => n.app) ? "" : " mates";
  return {
    title: !failed ? `${done}${kind} finished` : !done ? `${failed}${kind} could not finish` : `${done} finished, ${failed} could not`,
    body: some(list.map((n) => n.title)),
  };
}

/**
 *   Notification   Electron's. Its first use, `isSupported` too, has macOS ask the person whether the app may, once for good
 *   kept           { read(), write(mode) }
 *   quiet          () => whether nothing is to be shown now: the window is in front, or the app is quitting
 *   open           (to) a notification was clicked; `to` is null for one about several
 *   changed        () the state is to be told again
 */
function createNotices({ Notification, kept, quiet, open, changed = () => {}, now = Date.now, hold = HOLD, lateHold = LATE_HOLD, lateMost = LATE_MOST }) {
  const shown = new Set(); // one that nothing holds on to loses its click
  let asked = false, blocked = false;
  const mode = () => { const m = kept.read(); return MODES.includes(m) ? m : "all"; };
  const wanted = (kind) => { const m = mode(); return m === "all" || (m === "needs" && (kind === "needs" || kind === "card")); };
  const refused = (is) => { if (blocked !== is) { blocked = is; changed(); } };

  function show({ title, body, to = null }) {
    if (!Notification.isSupported()) return;
    asked = true;
    const n = new Notification({ title, body });
    shown.add(n);
    n.on("click", () => { shown.delete(n); open(to); });
    n.on("close", () => shown.delete(n));
    n.on("show", () => refused(false));
    n.on("failed", () => { shown.delete(n); refused(true); }); // macOS does not let the app: Electron has no other way to know
    n.show();
  }

  /** What ended, kept back for a moment: the newest of each mate or app. `again`: each that comes has it wait anew, up to `most`. */
  function pool(wait, again, most) {
    const list = new Map();
    let timer = null, first = 0;
    const flush = () => {
      timer = null;
      const all = [...list.values()].filter((n) => wanted(n.kind));
      list.clear();
      if (!all.length || quiet()) return;
      show(all.length === 1 ? all[0] : together(all));
    };
    return {
      add(n) {
        list.delete(n.key); list.set(n.key, n);
        if (timer && !again) return;
        if (timer) clearTimeout(timer); else first = now();
        timer = setTimeout(flush, again ? Math.max(0, Math.min(wait, first + most - now())) : wait);
        timer.unref?.();
      },
      drop() { clearTimeout(timer); timer = null; list.clear(); },
    };
  }
  const fresh = pool(hold, false), late = pool(lateHold, true, lateMost);

  return {
    /** `kind`: "needs" the person, a "card" given to them, "done" or "failed". `key`: whose it is; `app`: an app's; `at`: when it ended, if that may be long ago. */
    take(n) {
      if (quiet() || !wanted(n.kind)) return;
      if (n.kind === "needs" || n.kind === "card") return show(n);
      (n.at && now() - n.at > LATE ? late : fresh).add(n);
    },
    /** The person wrote to a mate: from now on there is something to hear of, so macOS may ask them. */
    ask() { if (asked || mode() === "off") return; asked = true; Notification.isSupported(); },
    state: () => ({ mode: mode(), ...(blocked ? { blocked: true } : {}) }),
    choose(next) { if (!MODES.includes(next)) throw new Error("There is no such choice."); kept.write(next); changed(); },
    /** They went to allow it. Whether they did shows with the next one. */
    looked: () => refused(false),
    close() { fresh.drop(); late.drop(); },
  };
}

module.exports = { createNotices };
