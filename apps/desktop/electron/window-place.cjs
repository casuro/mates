// The window opens where it was, at the size it had, or in the middle of a screen when that place is not there any more.

const SIZE = { width: 1280, height: 840 }, LEAST = { width: 860, height: 560 };
const STRIP = 36; // px of its upper edge, by which it is moved
const HOLD = 120; // px of that which must be on a screen
const REST = 400; // ms without a change before it is kept

const isPlace = (p) => Boolean(p) && ["x", "y", "width", "height"].every((k) => Number.isFinite(p[k]));
const overlap = (from, length, start, size) => Math.min(from + length, start + size) - Math.max(from, start);

/** Bounds for a new window. `kept`: what was saved, of any age; `areas`: the work areas of the screens, the main one first. */
function placeFor(kept, areas) {
  const fit = (size, area) => ({ width: Math.min(Math.max(size.width, LEAST.width), area.width), height: Math.min(Math.max(size.height, LEAST.height), area.height) });
  if (!isPlace(kept)) return fit(SIZE, areas[0]); // no place: Electron puts it in the middle
  const seen = (a) => { const w = overlap(kept.x, kept.width, a.x, a.width), h = overlap(kept.y, STRIP, a.y, a.height); return w >= HOLD && h >= STRIP / 2 ? w : 0; };
  const area = areas.reduce((best, a) => (seen(a) > seen(best) ? a : best), areas[0]);
  if (!seen(area)) return fit(kept, areas[0]);
  return { x: Math.round(kept.x), y: Math.round(Math.max(kept.y, area.y)), ...fit(kept, area) };
}

/** `keep`: { read() => what was kept, write(place) }. */
function createWindowPlace({ screen, keep }) {
  return {
    bounds() { const main = screen.getPrimaryDisplay(); return { minWidth: LEAST.width, minHeight: LEAST.height, ...placeFor(keep.read(), [main, ...screen.getAllDisplays().filter((d) => d.id !== main.id)].map((d) => d.workArea)) }; },
    follow(win) {
      let timer = null;
      const save = () => {
        clearTimeout(timer); timer = null;
        if (win.isDestroyed()) return;
        const { x, y, width, height } = win.isFullScreen() ? win.getNormalBounds() : win.getBounds(), next = { x, y, width, height };
        if (JSON.stringify(next) !== JSON.stringify(keep.read())) try { keep.write(next); } catch (e) { console.error(`[mates] the window's place could not be kept: ${e.message}`); }
      };
      const later = () => { clearTimeout(timer); timer = setTimeout(save, REST); };
      for (const what of ["resize", "move"]) win.on(what, later);
      win.on("close", () => { if (timer) save(); });
    },
  };
}

module.exports = { createWindowPlace, placeFor };
