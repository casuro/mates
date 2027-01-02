// Loaded before the app in a test run only (electron -r e2e/stand-ins.cjs .). It points the app at the
// stand-in claude, codex and grok in e2e/stand-in, since the app looks in the usual places before PATH, and
// keeps the test's window out of sight and off the Dock, so whoever is using the Mac never meets it. The app is unchanged.
const path = require("node:path");
const fs = require("node:fs");

if (!process.env.E2E_DIR || !process.env.MATES_USER_DATA) throw new Error("Start this through e2e/run.mjs.");
if (process.env.E2E_REAL !== "1") {
  // The test's own site is on this computer, where a mate may not go otherwise.
  const pages = require("../electron/browser.cjs"), create = pages.createBrowser;
  pages.createBrowser = (o) => create({ ...o, localForTests: true });
  const find = require("../electron/agents/find.cjs");
  find.find = async (name) => {
    let plans = {}; try { plans = JSON.parse(fs.readFileSync(path.join(process.env.E2E_DIR, "plans.json"), "utf8")); } catch { /* all signed in */ }
    return (plans[name] ?? (name === "grok" ? "missing" : "ok")) === "missing" ? null : path.join(__dirname, "stand-in", name);
  };
}
if (process.env.E2E_REAL !== "1") {
  // Building apps on this Mac without a download: its tools are there once Download was pressed, over a restart too.
  const had = path.join(process.env.E2E_DIR, "tools-are-here"), tools = require("../../../tests/desktop-app-tools.cjs");
  require("../electron/local-apps/kit.cjs").createKit = () => { const kit = tools.standInKit({ had: () => fs.existsSync(had), slow: 1200 }); kit.on(({ is }) => { if (is === "ready") fs.writeFileSync(had, ""); }); return kit; };
  require("../electron/local-apps/project.cjs").createProjects = (o) => tools.standInProjects(o);
}
const { app, BrowserWindow, clipboard, dialog, globalShortcut, Menu, safeStorage, shell } = require("electron");
// Electron would put an alert on the person's screen and wait there.
for (const what of ["uncaughtException", "unhandledRejection"]) process.on(what, (e) => { console.error(e); process.exit(1); });
// Shown as far as the app knows, and to nobody else: see-through, far off the screen, never with the keyboard.
app.dock?.hide(); app.setActivationPolicy?.("accessory");
if (app.dock) app.dock.show = async () => {};
const quiet = BrowserWindow.prototype.showInactive, hide = (w) => { w.setOpacity(0); w.setIgnoreMouseEvents(true); w.setFocusable(false); w.setHiddenInMissionControl?.(true); w.setPosition(-20000, -20000); };
app.on("browser-window-created", (_e, w) => hide(w));
BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive = function () { hide(this); quiet.call(this); hide(this); };
BrowserWindow.prototype.focus = function () {};
app.focus = () => {};
// The way back from a sign-in belongs to the person's own copy of the app, and the Keychain to the person.
app.setAsDefaultProtocolClient = () => true;
safeStorage.isEncryptionAvailable = () => true;
// Not readable as it lies, so a secret found in a file was written without being kept this way.
safeStorage.encryptString = (text) => Buffer.from(`kept:${Buffer.from(text).toString("hex")}`);
safeStorage.decryptString = (kept) => Buffer.from(kept.toString().replace(/^kept:/, ""), "hex").toString();
if (process.env.E2E_REAL !== "1") {
  // Nothing outside this computer is ever asked, whatever goes wrong above.
  const ask = globalThis.fetch, local = /^(localhost|127\.0\.0\.1|\[::1\])$/;
  globalThis.fetch = async (input, init) => { const { hostname } = new URL(typeof input === "string" ? input : input.url ?? input); if (!local.test(hostname)) { console.error(`[e2e] refused a request to ${hostname}`); throw new TypeError("no connection"); } return ask(input, init); };
  const cloud = require("./cloud.cjs").standInCloud(path.join(__dirname, "..")).then((s) => { global.e2eCloud = s; }), ready = app.whenReady();
  app.whenReady = () => cloud.then(() => ready); // the app begins when its server is there
}
// Kept for the test to read instead of put on the person's screen, or opened in their browser.
global.e2eLinks = [];
shell.openExternal = async (url) => { global.e2eLinks.push(url); };
clipboard.writeText = (text) => { global.e2eCopied = text; }; // the clipboard is the person's
// Kept too: a key of the whole Mac is the person's own.
global.e2eShortcuts = new Map();
globalShortcut.register = (keys, press) => { if (global.e2eTaken) return false; global.e2eShortcuts.set(keys, press); return true; };
globalShortcut.unregister = (keys) => { global.e2eShortcuts.delete(keys); };
globalShortcut.isRegistered = (keys) => global.e2eShortcuts.has(keys);
// So is a question: the test says in `e2eAnswer` which button is pressed, or the first is.
global.e2eQuestions = [];
dialog.showMessageBox = async (...args) => { global.e2eQuestions.push(args.at(-1).message); return { response: global.e2eAnswer ?? 0 }; };
// Nothing appears in the person's menu bar either: only what its menu would hold.
const icon = require("../electron/menu-icon.cjs");
icon.createMenuIcon = (does) => ({ look: (state) => { global.e2eMenuIcon = icon.menuFor(icon.whoOf(state), does); } });
global.e2eNotices = []; global.e2eAsked = 0;
// Electron's own is not touched at all: making one, or asking whether there are any, has macOS put its question on the person's screen.
class StandInNotification extends require("node:events") {
  constructor(words) { super(); Object.assign(this, words); }
  static isSupported() { global.e2eAsked++; return true; }
  show() { global.e2eNotices.push({ title: this.title, body: this.body, click: () => this.emit("click") }); this.emit(global.e2eBlocked ? "failed" : "show"); }
}
const notices = require("../electron/notices.cjs"), { createNotices } = notices;
notices.createNotices = (o) => createNotices({ ...o, Notification: StandInNotification });
// A window built elsewhere, for while src/ is being worked on.
const load = BrowserWindow.prototype.loadFile;
if (process.env.E2E_DIST) BrowserWindow.prototype.loadFile = function (file) { return load.call(this, path.join(process.env.E2E_DIST, path.basename(file))); };
