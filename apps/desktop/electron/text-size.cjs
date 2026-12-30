// How large the window's own page is drawn: Settings > General, and Zoom In and Out in the View menu, which step through the same sizes.

const SIZES = { small: 0.9, default: 1, large: 1.15, larger: 1.3 }, IDS = Object.keys(SIZES);
const STRIP = 36, LIGHTS = 14; // px: the page's top strip, and the window's own buttons in the middle of it

/** `keep`: { read() => a size's id, write(id) }. `window`: () => the app's window, or null. */
function createTextSize({ keep, window, on = () => {} }) {
  const now = () => (IDS.includes(keep.read()) ? keep.read() : "default");
  const lights = (id = now()) => ({ x: 13, y: Math.round((STRIP * SIZES[id] - LIGHTS) / 2) });
  function apply(win = window()) {
    if (!win || win.isDestroyed()) return;
    win.webContents.setZoomFactor(SIZES[now()]);
    win.setWindowButtonPosition?.(lights());
  }
  function set(id) {
    if (!IDS.includes(id)) throw new Error("There is no such size.");
    if (id !== now()) keep.write(id);
    apply();
    on(id);
  }
  return {
    now, set, lights,
    step: (by) => set(IDS[Math.min(IDS.length - 1, Math.max(0, IDS.indexOf(now()) + by))]),
    /** A new window: the size is its own, not that of every page from the same place. */
    follow(win) { win.webContents.setZoomMode("isolated"); win.webContents.on("dom-ready", () => apply(win)); },
    /** A part of the page, in the window's own points, for a native view over it. */
    inWindow(rect) { const z = SIZES[now()]; return rect && z !== 1 ? Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, Number.isFinite(v) ? v * z : v])) : rect; },
  };
}

module.exports = { createTextSize, SIZES };
