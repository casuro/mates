// The bar of Wingmate (mac-control.cjs), at the top of the screen: it grows out of the notch, or hangs from the middle of the edge where there is none.
// One clear window over everything, the menu bar and full screen apps too, on every space. It never takes the keyboard, and what is beside the bar's
// own shape can be clicked through it. Its page is src/bar.tsx, which says how large that shape is.

const { execFile } = require("node:child_process");
const path = require("node:path");
const { guardIpc, fromMainFrame } = require("./ipc-guard.cjs");

const WIDTH = 400, HEIGHT = 240; // the window, always; the shape grows in it
const LEAVES = 320; // ms in which the page folds it up
const LOOKS = 40; // ms between two looks at where the pointer is
const LOW = 24; // px, the least a bar without a notch is high

/** Electron does not know of notches. This asks macOS: how wide and high each display's is, by its CGDirectDisplayID, which Electron's `display.id` is too. */
const ASKS = `ObjC.import("AppKit"); JSON.stringify($.NSScreen.screens.js.map((s) => [s.deviceDescription.js.NSScreenNumber.js, { width: s.frame.size.width - s.auxiliaryTopLeftArea.size.width - s.auxiliaryTopRightArea.size.width, height: s.safeAreaInsets.top }]).filter(([, n]) => n.height > 0))`;
const askNotches = () => new Promise((yes) => { execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", ASKS], { timeout: 5000 }, (_e, out) => { try { yes(new Map(JSON.parse(out))); } catch { yes(new Map()); } }); });

/** Where the window is on a display. */
const frameOf = ({ bounds }) => ({ x: Math.round(bounds.x + (bounds.width - WIDTH) / 2), y: bounds.y, width: WIDTH, height: HEIGHT });
/** What the bar grows from there. No `width`: there is no notch, and it is as high as the menu bar. */
const notchOf = ({ id, bounds, workArea }, notches) => notches.get(id) ?? { width: 0, height: Math.max(LOW, workArea.y - bounds.y) };
/** Whether a point of the screen is on the shape, which hangs in the middle of the window's upper edge. */
const isOn = ({ x, y }, frame, { width, height }) => Math.abs(x - frame.x - frame.width / 2) <= width / 2 && y >= frame.y && y < frame.y + height;

/** `calls`: () => mac-control.cjs. */
function createMacBar({ BrowserWindow, screen, ipcMain, calls }) {
  let win = null, at = null, size = { width: 0, height: 0 }, state = null, notches = new Map();
  let folding = null; // while it folds up, to go away or to another display
  let looking = null, through = true;

  const pointed = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const seen = () => state && { ...state, notch: notchOf(at, notches) };
  const say = (what) => win.webContents.send("on:bar", what);

  function look() {
    const now = Boolean(folding) || !isOn(screen.getCursorScreenPoint(), frameOf(at), size);
    if (now !== through) win.setIgnoreMouseEvents(through = now);
  }

  function open() {
    at = pointed();
    through = true;
    size = { width: 0, height: 0 }; // until the page says
    win = new BrowserWindow({
      ...frameOf(at), title: "Wingmate", type: "panel", show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, acceptFirstMouse: true, skipTaskbar: true, enableLargerThanScreen: true, // else macOS keeps it below the menu bar
      webPreferences: { preload: path.join(__dirname, "bar-preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
    });
    const mine = win;
    mine.setIgnoreMouseEvents(true);
    mine.setAlwaysOnTop(true, "screen-saver");
    mine.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    mine.on("closed", () => { if (win === mine) { win = null; ended(); calls().stop(); } });
    mine.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    mine.webContents.on("will-navigate", (e) => e.preventDefault());
    mine.once("ready-to-show", () => mine.showInactive());
    looking = setInterval(look, LOOKS);
    void mine.loadFile(path.join(__dirname, "..", "dist", "bar.html"));
  }
  function ended() { clearInterval(looking); clearTimeout(folding); folding = null; }

  /** Folds it up, and then does `next`. */
  function fold(next) {
    clearTimeout(folding);
    say(null);
    folding = setTimeout(() => { folding = null; next(); }, LEAVES);
  }
  const unfold = () => { win.setBounds(frameOf(at)); say(seen()); };

  /** The displays are others, or placed or sized in another way. */
  async function measure() {
    notches = await askNotches();
    if (!win || !state) return;
    at = screen.getAllDisplays().find((d) => d.id === at.id) ?? pointed();
    if (!folding) unfold();
  }
  for (const what of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(what, () => void measure());
  void measure();

  const { handle } = guardIpc(ipcMain, (e) => fromMainFrame(win, e));
  handle("bar.state", seen);
  handle("bar.stop", () => calls().stop());
  handle("bar.allow", (what) => calls().allow(what));
  handle("bar.move", (to) => calls().move(to));
  handle("bar.answer", (yes) => calls().answer(yes));
  handle("bar.size", (width, height) => { if ([width, height].every((n) => Number.isFinite(n) && n >= 0)) size = { width, height }; });

  return {
    /** How loud it is, 0 to 1. */
    level(level) { if (win && !folding) win.webContents.send("on:level", level); },
    /** What it shows, or null: it goes away. With a `display` it goes along to that one, and without it stays where it is. */
    show(next) {
      const was = state;
      state = next;
      if (!next) { if (win && was) fold(() => { const old = win; win = null; ended(); old.destroy(); }); return; }
      if (!win) return open();
      if (!was) { ended(); looking = setInterval(look, LOOKS); at = pointed(); return unfold(); } // pressed again while it was going away
      const to = next.display !== at.id && screen.getAllDisplays().find((d) => d.id === next.display);
      if (to) { at = to; fold(unfold); } else if (!folding) say(seen());
    },
  };
}

module.exports = { createMacBar, frameOf, notchOf, isOn };
