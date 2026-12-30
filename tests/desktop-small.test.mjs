import { expect, test } from "bun:test";
import { itemsFor } from "../apps/desktop/electron/context-menu.cjs";
import { createLoginStart } from "../apps/desktop/electron/login-start.cjs";
import { menuFor, whoOf } from "../apps/desktop/electron/menu-icon.cjs";
import { createQuit, question } from "../apps/desktop/electron/quit.cjs";
import { createTextSize } from "../apps/desktop/electron/text-size.cjs";
import { createWindowPlace, placeFor } from "../apps/desktop/electron/window-place.cjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
// What surrounds the mates in the Mac app: the right-click menu, the question before Quit, the window's place, the
// text size, start at login and the menu bar's icon. Nothing here opens a window or touches this Mac's settings.

const labels = (items) => items.map((i) => i.label ?? "-");

test("a right click offers what can be done with what is under it", () => {
  const did = [], contents = { replaceMisspelling: (w) => did.push(w), copy: () => did.push("copy"), cut() {}, paste() {}, session: { addWordToSpellCheckerDictionary: (w) => did.push(`learn ${w}`) } };
  const of = (p) => itemsFor({ editFlags: {}, linkURL: "", selectionText: "", dictionarySuggestions: [], ...p }, { contents, copy: (t) => did.push(t) });
  expect(of({})).toEqual([]);
  expect(labels(of({ selectionText: "words" }))).toEqual(["Copy"]);
  const typed = of({ isEditable: true, misspelledWord: "helo", dictionarySuggestions: ["hello", "help"], editFlags: { canPaste: true } });
  expect(labels(typed)).toEqual(["hello", "help", "Learn Spelling", "-", "Cut", "Copy", "Paste"]);
  expect(typed.slice(4).map((i) => i.enabled)).toEqual([false, false, true]);
  typed[0].click(); typed[2].click();
  const link = of({ linkURL: "https://a.test/x" });
  expect(labels(link)).toEqual(["Copy Link"]);
  link[0].click();
  expect(did).toEqual(["hello", "learn helo", "https://a.test/x"]);
  for (const linkURL of ["file:///Applications/Mates.app/index.html#", "javascript:void 0"]) expect(of({ linkURL })).toEqual([]);
});

function quitting(work, { answer = 0 } = {}) {
  const s = { asked: [], left: 0, at: 0, work };
  s.quit = createQuit({
    dialog: { showMessageBox: async (...a) => { s.asked.push(a.at(-1).message); return { response: answer }; } }, powerMonitor: { on: (_w, f) => { s.shutdown = f; } },
    window: () => null, working: () => s.work, leave: () => s.left++, now: () => s.at,
  });
  return s;
}

test("Quit asks only while something on this Mac would be cut off", async () => {
  expect(question({ names: ["June"] })).toBe("Quit while June is working?");
  expect(question({ names: ["June", "Max"] })).toBe("Quit while June and Max are working?");
  expect(question({ names: ["a", "b", "c"] })).toBe("Quit while 3 mates are working?");
  expect(question({ building: true })).toBe("Quit while an app is being built?");
  expect(quitting({}).quit.asks()).toBe(false);
  const yes = quitting({ names: ["June"] });
  expect([yes.quit.asks(), yes.quit.asks()]).toEqual([true, true]); // pressed twice: one question
  await Bun.sleep(0);
  expect([yes.asked.length, yes.left, yes.quit.asks()]).toEqual([1, 1, false]);
  const no = quitting({ names: ["June"] }, { answer: 1 });
  no.quit.asks(); await Bun.sleep(0);
  expect([no.left, no.quit.asks()]).toEqual([0, true]); // asked again the next time
});

test("a Mac that shuts down is not held up, and a shutdown that did not come is forgotten", () => {
  const s = quitting({ names: ["June"] });
  s.shutdown();
  expect(s.quit.asks()).toBe(false);
  s.at = 61_000;
  expect(s.quit.asks()).toBe(true);
});

const MAIN = { x: 0, y: 25, width: 1440, height: 875 }, SIDE = { x: 1440, y: 0, width: 1920, height: 1080 };
test("the window opens where it was, and in the middle of the main screen when that is gone", () => {
  expect(placeFor(null, [MAIN])).toEqual({ width: 1280, height: 840 });
  expect(placeFor(undefined, [{ ...MAIN, height: 700 }])).toEqual({ width: 1280, height: 700 });
  const there = { x: 1600, y: 100, width: 1500, height: 900 };
  expect(placeFor(there, [MAIN, SIDE])).toEqual(there);
  expect(placeFor(there, [MAIN])).toEqual({ width: 1440, height: 875 }); // the other screen was unplugged
  expect(placeFor({ x: 1400, y: 100, width: 900, height: 600 }, [MAIN])).toEqual({ width: 900, height: 600 }); // too little left to take hold of
  expect(placeFor({ x: -200, y: 60, width: 900, height: 600 }, [MAIN])).toEqual({ x: -200, y: 60, width: 900, height: 600 });
  expect(placeFor({ x: 10, y: 10, width: 900, height: 600 }, [MAIN]).y).toBe(25); // under the menu bar
  expect(placeFor({ x: "1", y: 0, width: 900, height: 600 }, [MAIN])).toEqual({ width: 1280, height: 840 });
});

test("the place is kept once the window rests, and as it was before full screen", async () => {
  let kept = null, full = false;
  const on = {}, win = { on: (w, f) => { on[w] = f; }, isDestroyed: () => false, isFullScreen: () => full, getBounds: () => ({ x: 1, y: 2, width: 900, height: 600 }), getNormalBounds: () => ({ x: 5, y: 6, width: 1000, height: 700 }) };
  createWindowPlace({ screen: {}, keep: { read: () => kept, write: (p) => { kept = p; } } }).follow(win);
  on.move(); on.close();
  expect(kept).toEqual({ x: 1, y: 2, width: 900, height: 600 });
  full = true; on.resize();
  await new Promise((r) => setTimeout(r, 450));
  expect(kept).toEqual({ x: 5, y: 6, width: 1000, height: 700 });
});

test("the text size is kept, stepped through, and moves native views along", () => {
  let kept; const zoomed = [], win = { isDestroyed: () => false, webContents: { setZoomFactor: (z) => zoomed.push(z) } };
  const size = createTextSize({ keep: { read: () => kept, write: (id) => { kept = id; } }, window: () => win });
  const rect = { x: 10, y: 20, width: 100, height: 200 };
  expect([size.now(), size.lights(), size.inWindow(rect)]).toEqual(["default", { x: 13, y: 11 }, rect]);
  size.step(-1); size.step(-1);
  expect(kept).toBe("small");
  size.set("larger"); size.step(1);
  expect([kept, zoomed.at(-1)]).toEqual(["larger", 1.3]);
  expect(size.inWindow(rect)).toEqual({ x: 13, y: 26, width: 130, height: 260 });
  expect(size.inWindow(null)).toBe(null);
  expect(() => size.set("huge")).toThrow();
});

test("start at login is macOS's own setting, and never one for a run from source", () => {
  const said = []; let is = { openAtLogin: false, status: "not-registered", wasOpenedAtLogin: true };
  const app = { getLoginItemSettings: () => is, setLoginItemSettings: (s) => { said.push(s); if (is.status !== "requires-approval") is = { ...is, ...s }; } };
  const start = createLoginStart({ app, installed: true });
  expect(start.get()).toBe(false);
  start.set(true);
  expect([start.get(), start.quietly()]).toEqual([true, true]);
  start.set(false);
  expect(said).toEqual([{ openAtLogin: true }, { openAtLogin: false }]);
  is = { openAtLogin: false, status: "requires-approval" };
  expect(() => start.set(true)).toThrow("System Settings");
  const source = createLoginStart({ app, installed: false });
  expect([source.get(), source.quietly()]).toEqual([null, false]);
  expect(() => source.set(true)).toThrow();
  expect(said).toHaveLength(3);
});

test("the menu bar's icon names who needs the person and who works", () => {
  const opened = [], mates = [{ id: "a", name: "June", status: "working" }, { id: "b", name: "Max", status: "waiting" }, { id: "c", name: "Mia", status: "idle" }];
  const does = { name: "Mates", openMate: (id) => opened.push(id), openApp() {}, quit() {} };
  const menu = menuFor(whoOf({ mates, needs: [{ mateId: "b" }, { mateId: "b" }] }), does);
  expect(labels(menu)).toEqual(["Needs you", "Max", "-", "Working", "June", "-", "Open Mates", "Quit"]);
  menu[1].click();
  expect(opened).toEqual(["b"]);
  expect(labels(menuFor(whoOf({ mates: [], needs: [] }), does))).toEqual(["Open Mates", "Quit"]);
});
