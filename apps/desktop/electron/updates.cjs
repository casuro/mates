// The app brings itself up to date. The release script (scripts/release.cjs) puts one small file beside the disk image, feed.json, which names the
// newest version. When that is newer than this one, Electron's own updater (Squirrel) fetches its zip, quietly, and takes it only when it is signed as
// this app is. It is put in place with a restart the window offers, never by itself, or with the next quit and start.
//
//   updater   Electron's autoUpdater
//   address   where the feed is, `downloads` of package.json. Without one, as from source, there are no updates
//   version   of this app
//   folder    where the app is: from the disk image it came on, it cannot be replaced
//   working   () => whether anything on this Mac would be cut short
//   windDown  async () => what is done before the app may end
//   leave     () => ends the app and starts it again, when the updater could not
//   on        () => `state()` is another now
//
// No Electron in this file, so tests run it.

const EVERY = 4 * 60 * 60_000, SETTLE = 3000, WOKEN = 15_000, TIMEOUT = 30_000, GIVE_UP = 60_000;
const READ_ONLY = /^\/Volumes\/|\/AppTranslocation\//;

const parts = (v) => (/^\d+\.\d+\.\d+$/.test(String(v)) ? String(v).split(".").map(Number) : null);
/** Whether `a` comes after `b`. What is no version never does. */
function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
}

function createUpdates({ updater, address, version, folder = "", working, windDown, leave, on, fetch = globalThis.fetch, every = EVERY, settle = SETTLE, woken = WOKEN }) {
  if (!address) return { state: () => undefined, start() {}, check: async () => {}, next: async () => {}, look() {}, woke() {}, stop() {} };
  const feed = `${address}/feed.json`;
  let now = { state: "none" }, failures = 0, byHand = false, leaving = false, timer = null, soon = null, still = null;
  const set = (next) => { now = next; on(); };
  /** One failure nobody asked about is not told: the next check may do. */
  function failed(what, e) {
    console.error(`[mates] ${what}: ${e?.message ?? e}`);
    failures += 1;
    set(byHand || failures > 1 ? { state: "failed", ...(now.version && { version: now.version }) } : { state: "none" });
    byHand = false;
  }

  updater.on("error", (e) => {
    if (leaving) return leave(); // everything was closed for it
    if (now.state === "downloading") failed("the update could not be fetched", e);
  });
  // The feed was changed between our look and the updater's.
  updater.on("update-not-available", () => { if (now.state === "downloading") { byHand = false; set({ state: "none" }); } });
  updater.on("update-downloaded", () => {
    if (now.state !== "downloading") return;
    failures = 0; byHand = false;
    set({ ...now, state: "ready" });
  });

  /** `asked`: by the person, who is told how it went. */
  async function check(asked = false) {
    if (asked) byHand = true;
    if (["checking", "downloading", "ready"].includes(now.state)) return;
    const quiet = now.state === "failed" && !byHand ? now : null; // it goes on saying so until there is better news
    if (!quiet) set({ state: "checking" });
    try {
      const answer = await fetch(feed, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT) });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      const said = await answer.json();
      if (!parts(said?.currentRelease)) throw new Error("the feed names no version");
      if (!newer(said.currentRelease, version)) { const told = byHand; byHand = false; failures = 0; return set({ state: "none", ...(told && { newest: true }) }); }
      set({ state: "downloading", version: said.currentRelease, ...(said.notes && { notes: said.notes }) });
      if (READ_ONLY.test(folder)) throw new Error("the app is not in a folder it can be replaced in");
      updater.setFeedURL({ url: feed, serverType: "json" });
      updater.checkForUpdates();
    } catch (e) {
      // Offline is no trouble of the update's, unless somebody waits for the answer.
      if (now.state === "downloading") failed("the update could not be fetched", e);
      else { console.error(`[mates] updates could not be looked for: ${e?.message ?? e}`); if (byHand) { byHand = false; set({ state: "failed" }); } else if (!quiet) set({ state: "none" }); }
    }
  }

  async function restart() {
    if (leaving) return;
    leaving = true;
    clearInterval(timer); clearTimeout(soon); clearTimeout(still);
    await windDown();
    setTimeout(leave, GIVE_UP).unref?.();
    try { updater.quitAndInstall(); } catch (e) { console.error(`[mates] the update could not be put in place: ${e.message}`); leave(); }
  }

  /** The work on this Mac may have ended. A moment later, since one turn is often followed by the next. */
  function look() {
    if (!now.waiting || leaving) return;
    if (working()) { clearTimeout(still); still = null; return; }
    still ??= setTimeout(() => { still = null; if (now.waiting && !working()) void restart(); }, settle);
  }

  return {
    state: () => now,
    start() { void check(); timer = setInterval(() => void check(), every); timer.unref?.(); },
    check,
    /** What the button of the row does. Pressed again while it waits for the mates, it waits no longer. */
    async next() {
      if (now.state !== "ready") return check(true);
      if (now.waiting || !working()) return restart();
      set({ ...now, waiting: true });
    },
    look,
    /** The Mac was asleep, perhaps for longer than `every`. Its network needs a moment. */
    woke() { clearTimeout(soon); soon = setTimeout(() => void check(), woken); soon.unref?.(); },
    stop() { clearInterval(timer); clearTimeout(soon); clearTimeout(still); },
  };
}

module.exports = { createUpdates, newer };
