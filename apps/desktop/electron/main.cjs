// The app's main process: its window, menu, Dock badge and notifications, and what the window may ask
// (`window.api`, docs/mates-desktop.md). The work itself is in engine.cjs, tools.cjs, browser.cjs,
// app-preview.cjs and cloud/; this file only joins them to Electron. backends.cjs says who answers
// the window.

const { app, autoUpdater, BrowserWindow, clipboard, globalShortcut, Menu, Notification, WebContentsView, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, shell, systemPreferences, Tray } = require("electron");
require("./app-name.cjs").applyRunName(app); // first, before anything asks for the app's folder
const { execFile } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("./store.cjs");
const { createEngine } = require("./engine.cjs");
const { createTools, createDoor } = require("./tools.cjs");
const { createBoardTools } = require("./board-tools.cjs");
const { createJobs } = require("./jobs.cjs");
const { createAppTools } = require("./app-tools.cjs");
const { createPhoneTools } = require("./phone-tools.cjs");
const { createBrowser } = require("./browser.cjs");
const { createLogins } = require("./logins.cjs");
const { createPreview } = require("./app-preview.cjs");
const { createBackends } = require("./backends.cjs");
const { createAvatars, SCHEME: AVATARS } = require("./avatars.cjs");
const { normalize } = require("./avatar-pictures.cjs");
const { APPROVALS } = require("./approval.cjs");
const { createModels } = require("./models.cjs");
const { createUsage } = require("./usage.cjs");
const { createSummaries } = require("./summaries.cjs");
const { createSpeech } = require("./speech.cjs");
const { createSpeechEngine } = require("./speech-engine.cjs");
const { createMacEngine } = require("./mac-engine.cjs");
const { createMacChoice } = require("./mac-choice.cjs");
const { createMacControl, namesOf } = require("./mac-control.cjs");
const { createLessons } = require("./lessons.cjs");
const { createLessonTools } = require("./lesson-tools.cjs");
const { createShareTools } = require("./share-tools.cjs");
const { createMacPlans } = require("./mac-plans.cjs");
const { createMacBar } = require("./mac-bar.cjs");
const { windowMicrophone } = require("./microphone.cjs");
const { addContextMenus } = require("./context-menu.cjs");
const { createLoginStart } = require("./login-start.cjs");
const { createWallpaper } = require("./wallpaper.cjs");
const { createMenuIcon } = require("./menu-icon.cjs");
const { createQuit } = require("./quit.cjs");
const { createTextSize } = require("./text-size.cjs");
const { createWindowPlace } = require("./window-place.cjs");
const { guardIpc, fromMainFrame } = require("./ipc-guard.cjs");
const { TEMPLATES } = require("./templates.cjs");
const { find } = require("./agents/find.cjs");
const agents = { claude: require("./agents/claude.cjs"), codex: require("./agents/codex.cjs") }, grok = require("./agents/grok.cjs"); // no mate runs on Grok: only its usage is shown
const { createLog } = require("./log.cjs");
const { createUpdates } = require("./updates.cjs");
const { createTrouble, helpMenu } = require("./trouble.cjs");
const { APP_ID } = require("./instance.cjs");
const { source, downloads, news } = require("../package.json"); // each may be missing (README.md, "Updates and reports")
const { createNotices } = require("./notices.cjs");
const { createPresence } = require("./presence.cjs");
const { createCloud, SCHEME } = require("./cloud/index.cjs");
const { lessonIn } = require("./cloud/lesson-links.cjs");
const { createLocalApps } = require("./local-apps/index.cjs");
const { createKit } = require("./local-apps/kit.cjs");
const { createGit } = require("./local-apps/git.cjs");
const { createProjects } = require("./local-apps/project.cjs");
const { createBuilder } = require("./local-apps/builder.cjs");
const { createCloudAgent } = require("./local-apps/cloud-agent.cjs");
const { writeStarter, packages } = require("./local-apps/shared.cjs");

const log = createLog(path.join(app.getPath("userData"), "app.log"));
log.hear();
const trouble = createTrouble({ log, window: () => win, dialog, version: `${app.name} ${app.getVersion()}, macOS ${process.getSystemVersion()}, ${process.arch}`, repository: source, openLink, ask: () => send("on:report") });
trouble.watch(process, app);

// Before the app is ready, or it is refused. The window's page draws from it (index.html) and may do nothing else with it.
protocol.registerSchemesAsPrivileged([{ scheme: AVATARS, privileges: { standard: true, secure: true } }]);

const USAGE_EVERY = 10 * 60_000;

let win = null, quitting = false;
let engine = null, browser = null, store = null, door = null, backends = null, cloud = null, usage = null, models = null, summaries = null, preview = null, homes = null, logins = null, jobs = null, boards = null, appTools = null, lessonTools = null, shareTools = null, phoneTools = null, control = null, choice = null, lessons = null, bar = null, avatars = null, apps = null, menuIcon = null, windowPlace = null;
const pages = new Map(); // mate id -> what its browser shows, as last told
let macName = os.hostname().replace(/\.local$/, ""); // until the system has said how its owner calls it
let agentStatus = null, grokStatus = null; // null until the first look has ended

const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };
/** Only ever a web page, and only in the person's own browser: never a file, or another app's address. */
function openLink(url) {
  let u; try { u = new URL(String(url)); } catch { return; }
  if (u.protocol === "https:" || u.protocol === "http:") void shell.openExternal(u.href);
}

// ---- what the window is told ----

/** What a home, "mac" or "cloud", calls when something changed. */
const events = (home) => {
  const tell = (channel) => (...args) => backends?.tell(home, channel, ...args);
  return { state: changed, item: tell("on:item"), cleared: tell("on:cleared"), notes: tell("on:notes"), routines: tell("on:routines"), page: tell("on:page"), phone: tell("on:phone"), calls: tell("on:calls"), screen: tell("on:screen"), screenData: tell("on:screenData"), usage: tell("on:usage"), settings: tell("on:settings"), app: tell("on:app"), appSettings: tell("on:appSettings"), board: tell("on:board"), activity: tell("on:activity") };
};
const NO_PAGE = { url: "", title: "", loading: false, canBack: false, canForward: false };
async function openFolder(dir) { const error = await shell.openPath(dir); if (error) throw new Error(error); }
/** This Mac, as backends.cjs has a home. */
const mac = () => ({
  has: engine.has, activity: engine.activity,
  ready: (agent) => agentStatus?.[agent]?.ok !== false,
  state: () => ({ mates: engine.mates(), needs: engine.needs(), can: { agents: true, models: false, browser: true, computer: false, phone: false, notes: true, files: true, writeRoutines: true, clearChat: true, known: true, approvals: APPROVALS } }),
  chat: engine.chat, older: engine.older, tell: engine.tell, fit: models.fit, untold: engine.untold, create: (m) => engine.create(m || {}), update: (id, patch) => engine.update(id, patch || {}),
  async remove(id) { await engine.remove(id); pages.delete(id); },
  send: engine.send, stop: engine.stop, seen: engine.seen, clearChat: engine.clearChat, answer: engine.answer, known: engine.known, forget: engine.forget,
  notes: engine.notes, notesBy: engine.notesBy, saveNotes: (id, text) => engine.saveNotes(id, text), // no third word: that is how the engine knows a mate from its owner
  routines: engine.routines, saveRoutine: (id, r) => { engine.saveRoutine(id, r || {}); }, removeRoutine: engine.removeRoutine, runRoutine: engine.runRoutine,
  async openFiles(id) { store.mate(id); await openFolder(store.files(id)); },
  adopt: (id, cloudId) => cloud.hands.moveIn(cloudId, id),
  browser: { show: browser.show, go: browser.go, page: (id) => { store.mate(id); return pages.get(id) || NO_PAGE; } },
  usage: { get: usage.get, refresh: usage.refresh },
  start() { engine.start(); jobs.start(); usage.start(); }, tick: engine.tick, close: () => { summaries.close(); return Promise.all([engine.close(), usage.close(), models.close()]); },
});

/** Reads messages out loud, where there is a voice that can run (speech-engine.cjs). Elsewhere the window does not offer it. */
const speech = createSpeech({ on: (news) => send("on:speech", news) });

const state = () => ({ ...backends.state(), speech: speech.state() ?? undefined, mac: macName, notifications: notices.state(), agents: agentStatus, agentModels: models.state(), update: updates.state(), wingmate: control.state() ? choice.state() : undefined });
// ---- Wingmate (mac-control.cjs) ----

const SHORTCUT = "Control+Alt+Space";
/** For the window: also whether the shortcut is ours, which another app may have. */
const wingmate = () => { const now = control.state(); return now && { ...now, shortcut: globalShortcut.isRegistered(SHORTCUT) }; };
function controlled(now) {
  bar.show(now?.on ? now : null);
  if (!now) globalShortcut.unregister(SHORTCUT);
  else if (!globalShortcut.isRegistered(SHORTCUT)) globalShortcut.register(SHORTCUT, () => control.toggle());
  send("on:mac", wingmate());
  stayAwake();
}

/** Whether anyone can see the window. */
const watched = () => Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
let telling = false, awake = null;
const atWork = () => Boolean(engine.working() || cloud.hands.working() || control.working() || avatars.working() || apps.working());
/** While a mate is at work, not while it waits for its owner, which may take all night. */
function stayAwake() {
  const working = atWork();
  if (working && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
  else if (!working && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
  updates.look();
}
/** The avatars mates have, on both sides. null while a mate cannot be read, since nobody can say which is its own. */
function usedAvatars() {
  const here = engine.mates();
  return here.some((m) => m.problem) ? null : new Set([...here, ...cloud.state().mates].map((m) => m.avatar).filter(Boolean));
}
/** Many things change at once in a busy turn: they are told together. */
function changed() {
  if (telling) return;
  telling = true;
  setImmediate(() => {
    telling = false;
    if (quitting) return;
    const now = state();
    jobs.tell();
    appTools.look();
    phoneTools.watch();
    presence.look();
    send("on:state", now);
    app.dock?.setBadge(now.needs.length ? String(now.needs.length) : "");
    control.look();
    menuIcon?.look(now);
    stayAwake();
  });
}

const notices = createNotices({
  Notification, kept: { read: () => store.settings().notifications, write: (notifications) => store.saveSettings({ notifications }) },
  quiet: () => quitting || Boolean(win?.isFocused()), open: (to) => openIt(to), changed: () => changed(),
});
/** The chats in front of the person, for the cloud's part of each mate. */
const presence = createPresence({ mark: (id, here) => cloud?.inView(id, here), idOf: (id) => cloud?.mates().find((m) => backends?.idOf("cloud", m.id) === id)?.id ?? null });
/** `appId`, or `card`, in place of `mateId` when it is about an app, or a card. */
const notify = (home) => ({ mateId: own, appId, card, ...notice }) => {
  const mateId = own && (backends ? backends.idOf(home, own) : own), ofApp = appId && home === "cloud" ? apps.idOf(appId) : appId;
  if (own && !mateId) return; // the window does not show this one now
  notices.take({ ...notice, key: mateId || ofApp, app: Boolean(appId), to: card ?? (mateId || ofApp) });
};

/** The id the window has for a mate of this Mac. */
const inWindow = (id) => backends?.idOf("mac", id) ?? id;

/** The window may first have to be made, and its page to load: told when that page asks for the state, by which time it listens. */
let toOpen = null, listening = false;
function openIt(id) { toOpen = id; showWindow(); if (listening) tellOpen(); }
function tellOpen() {
  if (!toOpen) return;
  const id = toOpen; toOpen = null;
  send("on:state", state()); // it must be in the window's list before the window is asked to show it
  send("on:open", id);
}

async function checkAgents() {
  void models.refresh();
  const [claude, codex, itsGrok] = await Promise.all([agents.claude.status(), agents.codex.status(), grok.status()]);
  grokStatus = itsGrok;
  agentStatus = { claude, codex };
  changed();
  usage.signedIn();
}

// ---- the window ----

const textSize = createTextSize({ keep: { read: () => store?.settings().textSize, write: (id) => store.saveSettings({ textSize: id }) }, window: () => win, on: (id) => send("on:textSize", id) });
const loginStart = createLoginStart({ app });
const wallpaper = createWallpaper();
/** Whose work on this Mac a Quit would cut off. */
const leaving = createQuit({ dialog, powerMonitor, window: () => win, leave: () => app.quit(), working: () => ({
  names: [...engine.mates(), ...cloud.mates().filter((m) => cloud.hands.isHere(m.id))].filter((m) => m.status === "working").map((m) => m.name),
  other: engine.working() > 0 || cloud.hands.working(), building: apps.working(),
}) });
addContextMenus({ app, Menu, BrowserWindow, clipboard, window: () => win });

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Behind the page, seen while it loads and at an edge being dragged: the colour of its frame (src/styles.css). */
const ground = () => (nativeTheme.shouldUseDarkColors ? "#2a2a2a" : "#f0f4f9");
nativeTheme.on("updated", () => { if (win && !win.isDestroyed()) win.setBackgroundColor(ground()); });

function createWindow() {
  win = new BrowserWindow({
    ...windowPlace.bounds(), title: "Mates", show: false,
    backgroundColor: ground(),
    titleBarStyle: "hiddenInset", trafficLightPosition: textSize.lights(),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const mine = win;
  textSize.follow(mine);
  windowPlace.follow(mine);
  trouble.guard(mine);
  listening = false;
  mine.webContents.on("did-start-navigation", (e) => { if (e.isMainFrame && !e.isSameDocument) { listening = false; speech.stop(); backends.noDrafts(); presence.chats([]); } });
  mine.on("focus", () => presence.front(true));
  mine.on("blur", () => presence.front(false));
  mine.on("focus", () => void models.look()); // back from updating Claude Code or Codex, perhaps
  mine.once("ready-to-show", () => mine.show());
  mine.on("close", () => {
    // The views on it (a mate's page, an app) would go down with the window; a mate goes on working in its page.
    for (const id of pages.keys()) browser.show(id, null);
    speech.stop();
    cloud.leave();
    presence.front(false); presence.chats([]);
    backends.noDrafts();
    preview.hideAll();
  });
  mine.on("closed", () => { if (win === mine) win = null; });
  mine.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: "deny" }; });
  mine.webContents.on("will-navigate", (e, url) => { e.preventDefault(); openLink(url); });
  mine.webContents.on("will-attach-webview", (e) => e.preventDefault());
  // In full screen the traffic lights are hidden, so the page's top strip starts further left (src/Shell.tsx).
  const markFull = () => { if (!mine.isDestroyed()) void mine.webContents.executeJavaScript(`document.documentElement.toggleAttribute("data-full", ${mine.isFullScreen()})`).catch(() => {}); };
  mine.on("enter-full-screen", markFull);
  mine.on("leave-full-screen", markFull);
  mine.webContents.on("did-finish-load", markFull);
  void mine.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

/** A press of Cmd and `key`, for the window's own page to act on. */
const press = (key, code) => { if (win && !win.isDestroyed()) void win.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", code: "${code}", metaKey: true, cancelable: true })); 0`).catch(() => {}); };

/**
 * Cmd+W. With the keyboard in the window's own page, that page closes its tab and this is never reached. In
 * a mate's live page or a server's, which are views of their own, the key is handed to it. A small window,
 * such as a sign-in, closes itself.
 */
function closeTab(_item, focused) {
  if (focused && focused !== win) return focused.close();
  press("w", "KeyW");
}

/** Cmd+, and the same holds: a press the window's own page has taken never reaches the menu, so it counts once. */
function openSettings() {
  showWindow();
  win.webContents.focus(); // or the keyboard stays in the mate's page that Settings covers
  press(",", "Comma");
}

/** Settings show how it went. */
function lookForUpdates() {
  showWindow();
  if (listening) send("on:settingsPage", "general"); else win.webContents.once("did-finish-load", () => setTimeout(() => send("on:settingsPage", "general"), 500));
  void updates.check(true);
}

function menu() {
  const dev = !app.isPackaged;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: "about" }, ...(updates.state() ? [{ label: "Check for Updates…", click: lookForUpdates }] : []), { type: "separator" }, { label: "Settings…", accelerator: "Cmd+,", click: openSettings }, { type: "separator" }, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    { label: "File", submenu: [{ label: "Close Tab", accelerator: "Cmd+W", click: closeTab }, { role: "close", label: "Close Window", accelerator: "Cmd+Shift+W" }] },
    { role: "editMenu" },
    { label: "View", submenu: [...(dev ? [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }] : []), { label: "Actual Size", accelerator: "Cmd+0", click: () => textSize.set("default") }, { label: "Zoom In", accelerator: "Cmd+Plus", click: () => textSize.step(1) }, { label: "Zoom Out", accelerator: "Cmd+-", click: () => textSize.step(-1) }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    helpMenu(news ? [{ label: "What's New", click: () => openLink(news) }] : [], () => { showWindow(); trouble.report(); }),
  ]));
}

// ---- what the window may ask ----

function answerWindow() {
  const ipc = guardIpc(ipcMain, (e) => fromMainFrame(win, e));
  const named = (e) => { const said = cloud.naming(e?.message); return said === e?.message ? e : Object.assign(new Error(said), { code: e.code }); };
  const handle = (channel, fn) => ipc.handle(channel, async (...args) => { try { return await fn(...args); } catch (e) { throw named(e); } });
  handle("state", () => { listening = true; setImmediate(tellOpen); return state(); });
  for (const [name, fn] of Object.entries(trouble.calls)) handle(`trouble.${name}`, fn);
  // A box that was emptied is so on the disk too, at once: the window's storage gets there seconds later, and an app closed by force would have the
  // words back, which keep a mate from going back to Casuro.
  const { drafting } = backends.handlers;
  backends.handlers.drafting = async (id, has) => { await drafting(id, has); if (!has) win?.webContents.session.flushStorageData(); };
  /** Where a native view goes is measured in the page, which may be drawn larger. */
  const over = (fn) => (id, rect) => fn(id, textSize.inWindow(rect));
  for (const channel of ["browser.show", "apps.preview.show"]) backends.handlers[channel] = over(backends.handlers[channel]);
  const { send: write } = backends.handlers;
  backends.handlers.send = async (...args) => { const sent = await write(...args); notices.ask(); return sent; };
  const { "mateShare.copy": linkOf } = backends.handlers;
  backends.handlers["mateShare.copy"] = async (...args) => clipboard.writeText(await linkOf(...args));
  for (const [channel, fn] of Object.entries(backends.handlers)) handle(channel, fn);
  handle("textSize.get", () => textSize.now());
  handle("textSize.set", (id) => textSize.set(id));
  handle("loginStart.get", () => loginStart.get());
  handle("loginStart.set", (on) => loginStart.set(on));
  handle("wallpaper", () => wallpaper());
  handle("installUpdate", () => updates.next());
  handle("inView", (ids) => presence.chats(ids));
  handle("setNotifications", (mode) => notices.choose(mode));
  handle("openNotificationSettings", async () => { await shell.openExternal(`x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${APP_ID}`); notices.looked(); });
  handle("templates", () => TEMPLATES);
  handle("checkAgents", () => checkAgents());
  handle("speech.start", (message) => speech.start(message));
  handle("speech.remove", async () => { try { await speech.remove(); } finally { changed(); } });
  handle("speech.stop", (id) => speech.stop(String(id)));
  // A link pressed in the window may be a mail too; a page that is not the window's own may open none.
  handle("openLink", (url) => { if (/^mailto:[^?]/i.test(url)) void shell.openExternal(new URL(url).href); else openLink(url); });
  handle("mac.state", wingmate);
  handle("mac.toggle", () => control.toggle());
  handle("mac.stop", () => control.stop());
  handle("mac.choose", (on, model) => { choice.choose(on, model); changed(); });
  handle("mac.setAutopilot", (on) => { choice.setAutopilot(on); changed(); });
  handle("mac.setText", (text) => { choice.setText(text); changed(); });
  handle("mac.lessons.list", () => { const all = lessons.list(); cloud.lessons.look(); return all; }); // asked whenever the window comes to the front: a file may have been changed by hand
  handle("mac.lessons.save", (lesson) => lessons.save(lesson));
  handle("mac.lessons.remove", (id) => { const left = lessons.remove(id); cloud.lessons.removed(id); return left; });
  handle("mac.lessons.shared", () => cloud.lessons.shared());
  handle("mac.lessons.share", async (id) => clipboard.writeText(await cloud.lessons.share(id)));
  handle("mac.lessons.stopSharing", (id) => cloud.lessons.stop(id));
  handle("mac.lessons.look", (link) => cloud.lessons.open(link));
  handle("mac.lessons.add", (link, found) => { const id = cloud.lessons.add(link, found); return { id, list: lessons.list() }; });
  handle("mac.lessons.file", (lesson) => lessons.file(lesson));
  handle("mac.lessons.read", (text) => lessons.read(text));
  handle("mac.lessons.start", (id) => control.teach(lessons.get(id)));
  // The sign-ins of this Mac's mates, wherever a mate lives now: never asked of Casuro.
  handle("logins.list", () => logins.list());
  handle("logins.remove", (site) => browser.signOut(String(site)));
  handle("logins.answer", (id, save) => { for (const m of browser.asking()) if (inWindow(m) === id) browser.answer(m, save === true); });
}

// ---- starting and quitting ----

// One copy at a time: two would run the same routines twice and write over each other's files.
const first = app.requestSingleInstanceLock();
if (!first) app.quit();
app.on("second-instance", () => { if (engine) showWindow(); });
app.on("activate", () => { if (engine) showWindow(); });
app.on("window-all-closed", () => { /* mates and their routines go on without a window, until Quit */ });

// The way back from a sign-in in the person's browser, or the link of a lesson, which the window shows before anything is done with it. The address
// can come before there is anything to give it to.
let early = [];
app.on("open-url", (e, url) => { e.preventDefault(); if (early) early.push(url); else void openUrl(url); });
async function openUrl(url) {
  const lesson = lessonIn(url, SCHEME);
  if (lesson?.link !== undefined) return openIt({ lessonLink: lesson.link });
  if (lesson) { showWindow(); return openIt(await cloud.lessons.find(lesson.key).then((lessonId) => ({ lessonId }), (e) => ({ trouble: cloud.naming(e.message) }))); }
  // Another kind of address, which a later version may know. A sign-in that came back, however it did, is not one.
  if (!new RegExp(`^${SCHEME}:/*callback`, "i").test(url)) return openIt({ trouble: "This link needs a newer version of Mates." });
  try { if (await cloud.openUrl(url)) showWindow(); } catch (e) { console.error(`[mates] the way back from the sign-in: ${e.message}`); }
}
/** The address is claimed when a sign-in starts and not before: another copy of the app on this Mac may be waiting for it. */
const signingIn = (backend) => Object.assign(Object.create(backend), { signIn: (...args) => { app.setAsDefaultProtocolClient(SCHEME); return backend.signIn(...args); } });

/** Kept unreadable to other programs by a key in the person's Keychain. Without that it is not kept at all. */
const secrets = {
  encrypt(text) { if (!safeStorage.isEncryptionAvailable()) throw new Error("The Keychain is not available."); return safeStorage.encryptString(text).toString("base64"); },
  decrypt: (kept) => safeStorage.decryptString(Buffer.from(kept, "base64")),
  available: () => safeStorage.isEncryptionAvailable(),
};

let closed = false;
app.on("before-quit", (e) => {
  if (closed || !engine) return;
  e.preventDefault();
  if (quitting || leaving.asks()) return; // an update's restart, which waited for the mates itself, has `closed` by now
  void windDown().then(() => setImmediate(() => app.quit())); // not inside the quit that was just put off: Electron drops that one
});
/** What is done before the app may end, by a quit or by an update's restart (updates.cjs). */
function windDown() {
  quitting = true;
  updates.stop();
  const gone = presence.close();
  notices.close();
  preview.closeAll();
  speech.close();
  control.close();
  // The agents are given a moment to stop, so none is left running behind the app.
  return Promise.race([Promise.allSettled([homes.mac.close(), gone.then(() => homes.cloud.close()), browser.keep(), avatars.close(), apps.close()]), new Promise((r) => setTimeout(r, 5000))]).catch(() => {}).then(() => {
    door.close();
    closed = true;
  });
}
// Off from source, and in a build that names no address.
const updates = createUpdates({
  updater: autoUpdater, address: app.isPackaged && process.platform === "darwin" ? downloads : "", version: app.getVersion(), folder: app.getAppPath(),
  working: atWork, windDown, leave: () => { app.relaunch(); app.exit(); }, on: () => changed(),
});

void app.whenReady().then(() => {
  if (!first) return; // quitting: nothing of it may start
  store = openStore(app.getPath("userData"));
  windowPlace = createWindowPlace({ screen, keep: { read: () => store.settings().window, write: (place) => store.saveSettings({ window: place }) } });
  speech.use(createSpeechEngine({ dir: path.join(app.getPath("userData"), "voice"), onProgress: (part) => { speech.progress(part); if (part === 1) changed(); } }));
  let tools = null;
  door = createDoor(() => tools);
  logins = createLogins({ file: path.join(app.getPath("userData"), "logins"), secrets });
  /** Who keeps what a mate may do: one of Mates Cloud alone has a browser here too, once it worked on this Mac. */
  const keeperOf = (id) => (engine.has(id) ? engine : cloud.hands);
  browser = createBrowser({ window: () => win, logins, onLogin: (id, login) => send("on:loginAsk", inWindow(id), login),
    // Before all mates had the same sign-ins, each had its own: those are brought over once.
    before: store.settings().sharedSignIns ? null : store.mates().map((m) => m.id), brought: () => store.saveSettings({ sharedSignIns: true }),
    onPage: (id, page) => { pages.set(id, page); events(engine.has(id) ? "mac" : "cloud").page(id, page); }, ask: (id, need, signal) => cloud.hands.ask(signal, need) ?? engine.ask(id, need),
    knownSites: (id) => keeperOf(id).known(id).filter((k) => !k.button).map((k) => k.site), knownButtons: (id) => keeperOf(id).known(id).filter((k) => k.button), remember: (id, item) => keeperOf(id).remember(id, item), approval: (id) => keeperOf(id).approval(id), step: (id, said) => engine.step(id, said) });
  agents.codex.useHome(path.join(app.getPath("userData"), "codex"));
  avatars = createAvatars({
    dir: path.join(app.getPath("userData"), "avatars"), portraits: path.join(__dirname, "..", "dist", "faces").replace("app.asar", "app.asar.unpacked") /* Codex reads them, and cannot look into the archive */, codex: agents.codex, ready: () => agentStatus?.codex?.ok === true, full: () => usage.full("codex"),
    normalize: (bytes) => normalize(nativeImage, bytes), cloud: () => cloud?.avatars, used: usedAvatars,
    on: { making: (avatar) => send("on:avatar", avatar), changed() { changed(); cloud?.redraw(); }, limits: (said) => usage.heard("codex", said), spent: () => usage.spent("codex") },
  });
  protocol.handle(AVATARS, (request) => avatars.serve(request.url));
  usage = createUsage({ agents: { ...agents, grok }, status: () => agentStatus && { ...agentStatus, grok: grokStatus }, on: events("mac").usage, watched });
  models = createModels({ agents, on: changed });
  summaries = createSummaries({ agents, models, ready: (id) => agentStatus?.[id]?.ok !== false && !usage.full(id), keep: { read: store.summaries, write: store.saveSummaries }, on: { limits: usage.heard, spent: usage.spent } });
  engine = createEngine({ store, agents, door, browser, models, notify: notify("mac"), elsewhere: async (...a) => backends?.elsewhere(...a) ?? null, tell: (id, what, signal) => summaries.tell(backends?.keyOf(id) ?? id, what, signal), speaker: () => cloud?.whose()?.person, boards: () => boards.here(), lessons: () => lessonTools.here(), share: (id) => shareTools.here(id), apps: () => appTools, phone: () => phoneTools, locale: app.getLocale(), on: { ...events("mac"), limits: usage.heard, spent: usage.spent } });
  const board = () => cloud?.projects.agent;
  // Every own server knows its first admin by the same id, so there the server is part of who it is.
  const personHere = () => { const who = cloud?.whose(); return who ? (who.server.startsWith("own ") ? `${who.server} ${who.person}` : who.person) : null; };
  jobs = createJobs({ engine, store, board, person: personHere, onMac: (id) => backends.onMac(id) });
  boards = createBoardTools({ engine, board, jobs });
  appTools = createAppTools({ engine, store, apps: () => apps, hostOf: (id) => backends.hostHere(id) });
  phoneTools = createPhoneTools({ engine, store, phone: () => cloud.phone, cloudOf: (id) => backends.cloudOf(id), signedIn: () => Boolean(cloud?.signedIn()), person: personHere, onMac: (id) => backends.onMac(id) });
  lessonTools = createLessonTools({ engine, lessons: () => lessons, here: () => control?.state(), changed: () => send("on:lessons", lessons.list()) });
  shareTools = createShareTools({ engine, share: () => cloud.mateShare, cloudOf: (id) => backends?.cloudOf(id) ?? null, signedIn: () => Boolean(cloud?.signedIn()) });
  tools = createTools({ engine, store, browser, boards, apps: appTools, phone: phoneTools, lessons: lessonTools, share: shareTools });
  cloud = createCloud({
    dir: path.join(app.getPath("userData"), "cloud"), secrets, openLink, front: showWindow, notify: notify("cloud"), log, on: { ...events("cloud"), lessons: () => send("on:lessons", lessons.list()), lessonNote: (words) => send("on:lessonUnsent", cloud.naming(words)) }, locale: app.getLocale(),
    beforeSend: (id) => backends.beforeSend(id), avatars: () => avatars, lessons: () => lessons, deviceName: () => macName,
    mac: { side: (id) => backends.sideOf(id), host: (id) => backends.hostOf(id), files: store.files, remember: engine.remember, browser, page: (id) => pages.get(id) || NO_PAGE, guests: store.guests, openFolder },
    pickImage: async () => (await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }] })).filePaths[0] || null,
  });
  const said = (line) => console.log(`[wingmate] ${line}`); // not kept: it may hold what was said
  const plans = createMacPlans({ claude: () => find("claude"), codex: () => find("codex"), dir: path.join(app.getPath("userData"), "wingmate", "plans"), log: said });
  choice = createMacChoice({ keep: { read: () => store.settings().wingmate, write: (wingmate) => store.saveSettings({ wingmate }) }, agents: () => agentStatus, listed: models.state, plans, cloud });
  lessons = createLessons({ dir: path.join(app.getPath("userData"), "wingmate", "lessons"), saved: (id) => void cloud.lessons.saved(id).catch((e) => send("on:lessonUnsent", cloud.naming(e.message))) });
  bar = createMacBar({ BrowserWindow, screen, ipcMain, calls: () => control });
  control = createMacControl({ engine: createMacEngine({ dir: path.join(app.getPath("userData"), "wingmate", "program") }), dir: path.join(app.getPath("userData"), "wingmate", "data"), here: choice.here, payer: choice.payer, warm: choice.warm, open: choice.open, autopilot: choice.autopilot, text: choice.text, names: () => namesOf(backends.state()), shut: plans.close, problem: plans.problem, on: controlled, level: bar.level, log: said });
  // Building apps on this Mac: nothing of it runs before there is one.
  const forApps = path.join(app.getPath("userData"), "apps"), starter = { write: writeStarter, packages }, kit = createKit({ dir: path.join(app.getPath("userData"), "tools"), apps: path.join(forApps, "code") }), git = createGit({ kit });
  const projects = createProjects({ dir: path.join(forApps, "code"), kit, git, starter, electron: { BrowserWindow, session, shell } });
  apps = createLocalApps({
    dir: forApps, kit, git, projects, cloud, tell: summaries.tell, forget: summaries.forget, ready: (agent) => agentStatus?.[agent]?.ok !== false, send, changed, notify: notify("mac"), shut: (id) => preview?.close(id), openFolder,
    mate: (id) => { const m = engine.mates().find((x) => x.id === id); return m ? { name: m.name, face: m.face, avatar: m.avatar ? avatars.of(m.avatar) : null, voice: m.voice } : null; },
    makeBuilder: (its) => createBuilder({ dir: path.join(forApps, "chats"), projects, git, agents: { ...agents, cloud: createCloudAgent({ open: cloud.openBuilder }) }, createDoor, models, ...its, on: { ...its.on, limits: usage.heard, spent: usage.spent } }),
  });
  preview = createPreview({ electron: { WebContentsView, session }, window: () => win, openLink, cloud: apps.view, onPage: (id, page) => send("on:appPage", id, page) });
  homes = { mac: mac(), cloud: signingIn(cloud) };
  backends = createBackends({ ...homes, avatars, apps, preview, send, changed, pairs: { read: store.pairs, write: store.savePairs }, summaries });
  // The window's own page may hear the person, for a call, and needs nothing else.
  session.defaultSession.setPermissionRequestHandler(windowMicrophone({ window: () => win, ask: () => (process.platform === "darwin" ? systemPreferences.askForMediaAccess("microphone") : true) }));
  answerWindow();
  menu();
  menuIcon = createMenuIcon({ Tray, Menu, nativeImage, name: app.name, openMate: (id) => openIt(id), openApp: showWindow, quit: () => app.quit() });
  menuIcon.look(state());
  if (!win && !loginStart.quietly()) createWindow();
  // One that fails to start must not take the others with it.
  const each = (call) => { for (const [id, home] of Object.entries(homes)) void (async () => home[call]())().catch((e) => console.error(`[mates] ${id} ${call}: ${e.message}`)); };
  each("start");
  try { apps.start(); } catch (e) { console.error(`[apps] start: ${e.message}`); }
  avatars.watch();
  updates.start();
  powerMonitor.on("suspend", () => { presence.away("asleep", true); cloud.suspend(); });
  powerMonitor.on("lock-screen", () => presence.away("locked", true));
  powerMonitor.on("unlock-screen", () => presence.away("locked", false));
  powerMonitor.on("resume", () => { presence.away("asleep", false); cloud.resume(); each("tick"); apps.tick(); updates.woke(); });
  setInterval(() => { if (watched()) void cloud.usage.get().catch(() => {}); }, USAGE_EVERY).unref(); // this Mac's plans are read by usage.cjs
  const waiting = early; early = null;
  waiting.forEach((url) => void openUrl(url));
  void checkAgents();
  execFile("/usr/sbin/scutil", ["--get", "ComputerName"], (error, said) => { if (!error && said.trim()) { macName = said.trim(); changed(); } });
}).catch((e) => {
  trouble.failed("the app could not start", e);
  dialog.showErrorBox("Mates could not start", "Open it again.");
  app.exit(1);
});
