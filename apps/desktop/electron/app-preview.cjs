// The working copy of an app being built, or under "<id>:live" what is live, as a view over the window's side panel (src/apps/AppPanel.tsx).
// It is web code its builder wrote, so it has nothing of the person's: a session of its own that is kept
// in memory only, no permissions, no way out of its own address but to the person's own browser. What its pages ask for
// comes from the web or from the app itself, never from this computer or its network (wall.cjs).
//
// The address is served by Casuro's gateway, which lets in only who manages the app. A visitor it does not
// know is sent to <casuro>/apps/open/<app>?space=preview&state=...; the web app answers that page with a
// one-time code. Here no page is signed in: the way there is stopped, cloud/apps.cjs gets the code (`enter`),
// and the view goes on to the gateway with it.

const { wall } = require("./wall.cjs");

const ARRIVE_MS = 30_000;
const KEPT = 3; // views at once; the one unseen the longest goes first
const PRESSED_MS = 3000;
const FAILED = "The preview could not be opened.";
/** The builder's half-written file shows as Next's error box: not drawn while it works, as on the web. */
const NO_ERRORS = "nextjs-portal{display:none!important}";

const parse = (url) => { try { return new URL(url); } catch { return null; } };

const NO_PAGE = { url: "", title: "", loading: false, canBack: false, canForward: false };

/**
 * `cloud` is cloud.apps.view: open(id) => Promise<{ url, started }> as it comes into view, `started` when its computer
 * was started since the last time; close(id) as it goes; wake(id) starts the computer again; enter(url) => Promise<url>
 * answers the web's /apps/open/... address with the one to load instead, and signIn(url) says whether it is one; working(id): its builder is at work.
 * `local` in the answer of open: it is served by this Mac (local-apps/project.cjs), at an address of this computer and with nobody to sign in.
 * localForTests is for scripts/app-preview-test.cjs alone.
 */
function createPreview({ electron: { WebContentsView, session: sessions }, window: hostWindow, cloud, onPage = () => {}, openLink = () => {}, localForTests = false }) {
  const views = new Map(); // app id -> its view
  const web = (u) => Boolean(u) && (u.protocol === "https:" || (localForTests && u.protocol === "http:"));
  /** An address of this app's own preview; `local` is only ever said by this app itself. */
  const its = (t, u) => Boolean(u) && u.host === t.site && (web(u) || (t.local && u.protocol === "http:"));
  const alive = (t) => views.get(t.id) === t && !t.view.webContents.isDestroyed();

  function make(id) {
    if (!/^[\w-]{1,64}(?::live)?$/.test(String(id))) throw new Error("There is no such app.");
    const ses = sessions.fromPartition(`app-${id}`); // no "persist:": nothing of it is written to the disk
    ses.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler?.((_request, answer) => answer(null));
    const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, focusOnNavigation: false } });
    const t = { id, view, ses, site: "", local: false, host: null, rect: null, seen: Date.now(), opening: null, known: null, back: null, ready: false, arrive: null, signed: 0, pressed: 0, told: "", look: null, quiet: null };
    views.set(id, t);
    wall(ses, () => t.site);
    view.setBackgroundColor("#ffffff");
    view.setBorderRadius(10); // as its frame in the window, src/panels/ComputerPanel.tsx
    const wc = view.webContents;
    // Electron asks where to save it. Only what the person just pressed may ask that.
    ses.on("will-download", (e) => { if (!pressedNow(t)) e.preventDefault(); });
    wc.setAudioMuted(true);
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp"); // a call between browsers does not pass the wall
    const leaving = (e) => {
      if (e.isMainFrame === false) return;
      const to = parse(e.url);
      if (its(t, to)) return;
      e.preventDefault();
      if (!t.arrive) return away(t, to);
      if (to && cloud.signIn(to.href)) void letIn(t, to); else t.arrive.no(new Error(FAILED)); // nothing else would come: no use to wait
    };
    wc.on("will-navigate", leaving); wc.on("will-redirect", leaving);
    wc.on("will-attach-webview", (e) => e.preventDefault());
    wc.on("will-prevent-unload", (e) => e.preventDefault()); // "Leave this page?" is answered with leaving
    wc.on("input-event", (_e, input) => { if (/^(?:mouseDown|mouseUp|rawKeyDown|keyDown|touchStart|touchEnd)$/.test(input.type)) t.pressed = Date.now(); });
    wc.setWindowOpenHandler(({ url }) => {
      const to = parse(url);
      if (its(t, to)) setImmediate(() => { if (alive(t)) wc.loadURL(to.href).catch(() => {}); }); else away(t, to);
      return { action: "deny" };
    });
    wc.on("did-navigate", (_e, url) => {
      const at = parse(url);
      if (!t.arrive || !at || at.host !== t.site) return;
      if (at.pathname.startsWith("/_casuro/")) t.arrive.no(new Error(FAILED)); else t.arrive.yes(); // the gateway's own page: the code was refused
    });
    wc.on("did-fail-load", (_e, code, why, _url, main) => {
      if (!main || code === -3) return;
      if (t.arrive) return t.arrive.no(new Error(FAILED));
      // Chromium leaves an empty page here; the person should see that something went wrong.
      wc.executeJavaScript(`document.body.innerHTML='<p style="font:15px -apple-system,sans-serif;color:#555;text-align:center;margin-top:30vh"></p>';document.body.firstChild.textContent=${JSON.stringify(`The page did not open (${why || code}).`)}`).catch(() => {});
    });
    for (const e of ["did-navigate", "did-navigate-in-page", "page-title-updated", "did-start-loading", "did-stop-loading"]) wc.on(e, () => tell(t));
    wc.on("dom-ready", () => { t.quiet = null; hush(t); });
    wc.on("render-process-gone", () => { t.arrive?.no(new Error(FAILED)); t.opening = null; t.ready = false; if (alive(t)) { place(t); tell(t); } });
    return t;
  }
  function tell(t) {
    if (!alive(t)) return;
    const wc = t.view.webContents, h = wc.navigationHistory, at = parse(wc.getURL());
    // The gateway's callback carries a code: it is never shown, nor told.
    const now = !t.ready || !at || at.host !== t.site || at.pathname.startsWith("/_casuro/") ? { ...NO_PAGE, loading: Boolean(t.opening) && !t.ready }
      : { url: at.href, title: wc.getTitle(), loading: wc.isLoadingMainFrame(), canBack: h.canGoBack(), canForward: h.canGoForward() };
    const key = JSON.stringify(now);
    if (key !== t.told) { t.told = key; onPage(t.id, now); }
  }
  const pressedNow = (t) => Boolean(t.rect) && Date.now() - t.pressed < PRESSED_MS;
  /** A link to elsewhere, for the person's own browser: only when they pressed it, never by the page alone. */
  function away(t, to) { if (web(to) && pressedNow(t)) { t.pressed = 0; openLink(to.href); } }

  /** Tells the cloud that it is in view: every time it comes back, as every hiding was told too. */
  function ask(t) {
    const known = t.known = Promise.resolve(cloud.open(t.id));
    known.catch(() => { if (t.known === known) t.known = null; });
    return known;
  }
  /**
   * Its computer starting up takes it out of view and back while it is still being opened. The cloud signs in only what
   * is in view, so the opening waits for that, and for the cloud to have heard. Answers what the cloud last said.
   */
  async function inView(t) {
    for (;;) {
      while (alive(t) && !t.rect) await new Promise((yes) => { t.back = yes; });
      if (!alive(t)) throw new Error(FAILED);
      const known = t.known ?? ask(t), said = await known;
      if (t.rect && t.known === known) return said;
    }
  }

  /** What the web's /apps/open page does, for a visitor the gateway does not know yet. */
  async function letIn(t, from) {
    const { arrive } = t;
    try {
      if (++t.signed > 2) throw new Error(FAILED); // let in, and still not known
      const back = parse(from.searchParams.get("return")), to = (await inView(t), parse(await cloud.enter(from.href)));
      // The code opens this app: it goes to this app's address and nowhere else.
      if (!web(to) || to.host !== t.site || to.username || to.password) throw new Error(FAILED);
      if (web(back) && back.host === t.site && !to.searchParams.has("return")) to.searchParams.set("return", back.href);
      if (alive(t) && t.arrive === arrive) t.view.webContents.loadURL(to.href).catch(() => {});
    } catch (e) { arrive.no(e); }
  }

  /** Starts it and brings its first page. Asked again meanwhile, it is the same wait; after a failure, a new one. */
  function load(t) {
    return (t.opening ??= (async () => {
      const { url, local = false } = await inView(t), to = parse(url);
      if (!alive(t)) return;
      t.local = local && to?.hostname === "127.0.0.1"; t.site = to?.host ?? ""; t.signed = 0;
      if (!its(t, to)) throw new Error(FAILED);
      let timer;
      try {
        await new Promise((yes, no) => {
          t.arrive = { yes, no };
          timer = setTimeout(() => no(new Error("The preview took too long to open.")), ARRIVE_MS);
          t.view.webContents.loadURL(to.href).catch(() => {}); // did-navigate and did-fail-load say how it went
        });
      } finally { clearTimeout(timer); t.arrive = null; }
      t.ready = true;
      if (alive(t)) { t.view.webContents.navigationHistory.clear?.(); place(t); tell(t); } // nothing to go back to before its first page
    })().catch((e) => { t.opening = null; t.known = null; t.ready = false; if (alive(t)) { place(t); tell(t); } throw e; }));
  }

  function hush(t) {
    if (!alive(t)) return;
    const wc = t.view.webContents, on = Boolean(cloud.working?.(t.id));
    if (on && !t.quiet) t.quiet = wc.insertCSS(NO_ERRORS).catch(() => null);
    else if (!on && t.quiet) { const was = t.quiet; t.quiet = null; was.then((key) => key && wc.removeInsertedCSS(key)).catch(() => {}); }
  }

  /** In view again. One whose computer was started since it was last seen is loaded anew. */
  async function again(t) {
    const { started } = await t.known;
    if (started && alive(t)) t.view.webContents.reload();
  }
  function watch(t, on) {
    clearInterval(t.look); t.look = on ? setInterval(() => hush(t), 1000) : null;
    if (!on) void Promise.resolve(cloud.close(t.id)).catch(() => {});
  }

  function place(t) {
    const w = hostWindow();
    if (!w || w.isDestroyed()) return;
    if (t.host !== w) {
      w.contentView.addChildView(t.view); t.host = w;
      // The window's own page was loaded anew or crashed: whoever asked for this place is gone, and will not say so.
      const lost = () => { if (t.host === w) hide(t); }, own = w.webContents;
      own.on("did-navigate", lost); own.on("render-process-gone", lost);
      w.once("closed", () => { if (t.host === w) { t.host = null; if (t.rect) { t.rect = null; watch(t, false); } } });
      t.unhost?.(); t.unhost = () => { if (w.isDestroyed()) return; own.removeListener("did-navigate", lost); own.removeListener("render-process-gone", lost); };
    }
    if (t.rect) t.view.setBounds(t.rect);
    t.view.setVisible(Boolean(t.rect) && t.ready); // before its first page the window says how it stands, under it
  }
  function hide(t) {
    if (!alive(t) || !t.rect) return;
    t.rect = null; t.seen = Date.now();
    t.view.webContents.setAudioMuted(true);
    watch(t, false); place(t);
  }

  /** Resolves once the app shows; fails with what to tell the person. null: out of the way. */
  async function show(id, rect) {
    const known = views.get(id);
    if (!rect) { if (known) hide(known); return; }
    const n = (v) => Math.max(0, Math.round(Number(v) || 0));
    const t = known && alive(known) ? known : make(id), first = !t.rect;
    t.rect = { x: n(rect.x), y: n(rect.y), width: Math.max(1, n(rect.width)), height: Math.max(1, n(rect.height)) };
    place(t);
    if (first) {
      t.host?.contentView.addChildView(t.view); // above the others
      t.view.webContents.setAudioMuted(false);
      watch(t, true); void ask(t); t.back?.();
      const spare = [...views.values()].filter((v) => !v.rect).sort((a, b) => a.seen - b.seen);
      while (views.size > KEPT && spare.length) close(spare.shift().id);
    }
    if (first && t.ready) await again(t); else await load(t);
    if (first && alive(t)) { t.told = ""; tell(t); } // a panel just opened has not heard
  }
  async function reload(id) {
    const t = views.get(id);
    if (!t || !alive(t)) return void (await cloud.wake(id)); // it never came into view: the window waits for "ready"
    if (t.ready) return t.view.webContents.reload();
    await cloud.wake(id);
    if (alive(t) && t.rect) await load(t);
  }
  /** How it looks now, to stand in its place while something of the window lies over it. Kept nowhere. null: it does not show. */
  async function still(id) {
    const t = views.get(id);
    if (!t || !alive(t) || !t.rect || !t.ready) return null;
    const picture = await t.view.webContents.capturePage().catch(() => null);
    return picture && !picture.isEmpty() ? `data:image/jpeg;base64,${picture.toJPEG(90).toString("base64")}` : null;
  }
  /** Within the app only: a typed address is a page of it. */
  function go(id, where) {
    const t = views.get(id), w = String(where ?? "").trim();
    if (!t || !alive(t) || !t.ready) return;
    const wc = t.view.webContents, h = wc.navigationHistory;
    if (w === "back") { if (h.canGoBack()) h.goBack(); } else if (w === "forward") { if (h.canGoForward()) h.goForward(); }
    else { const { origin } = new URL(wc.getURL()), to = parse(`${origin}/${w.replace(/^[/\\]+/, "")}`); if (to?.host === t.site) wc.loadURL(to.href).catch(() => {}); }
  }
  /** Its view and everything it kept: the app was deleted, or somebody else is about to be signed in. */
  function close(id) {
    const t = views.get(id); if (!t) return;
    if (t.rect) { t.rect = null; watch(t, false); }
    views.delete(id); t.back?.();
    t.arrive?.no(new Error(FAILED));
    t.unhost?.();
    if (t.host && !t.host.isDestroyed()) t.host.contentView.removeChildView(t.view);
    if (!t.view.webContents.isDestroyed()) t.view.webContents.close({ waitForBeforeUnload: false });
    void t.ses.clearStorageData().catch(() => {});
  }
  const hideAll = () => { for (const t of views.values()) hide(t); };
  const closeAll = (which = () => true) => { for (const id of [...views.keys()]) if (which(id)) close(id); };
  return { show, reload, go, still, close, hideAll, closeAll };
}

module.exports = { createPreview };
