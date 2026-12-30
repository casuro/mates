// A picture of a page of an app's preview, for its builder: drawn by a view nobody sees, with nothing kept and nothing allowed.

const { wall } = require("../wall.cjs");

const WAIT = 30_000, SETTLE = 900; // ms: for the page, and for what fades in

async function photograph(electron, base, { path: where = "/", width = 1280, height = 800, screen = 0 } = {}) {
  const url = new URL(where, base);
  if (url.origin !== new URL(base).origin) throw new Error("Only a page of this app can be looked at.");
  const session = electron.session.fromPartition(`app-look-${url.host}`, { cache: false }); // in memory, one for each app
  wall(session, () => url.host, { stay: true });
  session.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.setPermissionCheckHandler(() => false);
  const window = new electron.BrowserWindow({ show: false, width, height, useContentSize: true, enableLargerThanScreen: true, frame: false, webPreferences: { session, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true, backgroundThrottling: false } });
  const { webContents: page } = window;
  try {
    page.setAudioMuted(true);
    page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    page.on("will-navigate", (e, to) => { if (new URL(to).origin !== url.origin) e.preventDefault(); });
    let late;
    const loaded = page.loadURL(url.href).catch((e) => { if (e.code !== "ERR_ABORTED") throw e; });
    await Promise.race([loaded, new Promise((_go, no) => { late = setTimeout(() => no(new Error("The page took too long.")), WAIT); })]).finally(() => clearTimeout(late));
    const there = await page.executeJavaScript(`(async () => {
      const calm = (ms) => new Promise((go) => setTimeout(go, ms));
      await Promise.race([document.fonts.ready, calm(5000)]);
      const all = document.documentElement, top = ${Number(screen)} * innerHeight;
      if (top && top >= all.scrollHeight - 1) return false;
      scrollTo({ top, behavior: "instant" });
      await Promise.race([Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((go) => { i.onload = i.onerror = go; }))), calm(5000)]);
      await calm(${SETTLE});
      return true;
    })()`, true);
    if (!there) return null;
    return (await page.capturePage()).toJPEG(82);
  } finally { window.destroy(); }
}

module.exports = { photograph };
