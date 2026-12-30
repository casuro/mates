// What the app does when something of it breaks, and "Report a Problem..." of the Help menu. log.cjs keeps the lines. A
// report is an issue on GitHub that its owner submits there, in their own browser, or a file. Nothing is sent from here, and an
// issue is public: the log goes into one only when its owner pastes it.
// Electron is given by main.cjs: tests run it without.

const fs = require("node:fs");
const { describe } = require("./log.cjs");

const SOON = 60_000, TRIES = 2; // a window that died is loaded anew by itself this often in this long
const WORDS = 4000, TITLE = 80, ADDRESS = 7500; // GitHub refuses a longer address

/** GitHub's page for a new issue, filled in. null: it would not fit. */
function issueUrl(repository, text, version) {
  const first = text.split("\n")[0].trim(), title = first.length > TITLE ? `${first.slice(0, TITLE - 1).trimEnd()}…` : first;
  const url = `${repository.replace(/\/+$/, "")}/issues/new?${new URLSearchParams({ title, body: `${text}\n\n${version}` })}`;
  return url.length > ADDRESS ? null : url;
}

/**
 *   window()       the app's window, or null
 *   version        "Mates 0.0.2, macOS 26.5, arm64"
 *   ask()          opens the report in the window's page
 *   repository     where issues are, "https://github.com/...", or empty while there is none: then a report is only saved
 *   openLink(url)  opens the person's own browser
 */
function createTrouble({ log, window, dialog, version, repository, ask, openLink, now = Date.now }) {
  let shown = "", asked = false, hears = false, told = new Map(), died = [];

  /** The same thing over and over is one line a minute, or it would push everything else out. */
  function failed(what, error) {
    const line = `${what}: ${describe(error)}`;
    if (now() - (told.get(line) ?? -Infinity) < SOON) return;
    if (told.size > 100) told = new Map();
    told.set(line, now());
    log(line);
  }

  function watch(process, app) {
    process.on("uncaughtException", (e) => failed("the app", e)); // in place of Electron's window with the raw error; the app goes on, as it does there
    process.on("unhandledRejection", (e) => failed("the app, waiting", e));
    app.on("child-process-gone", (_e, { type, reason, exitCode }) => { if (reason !== "clean-exit" && reason !== "killed") log(`a helper of the app ended: ${type}, ${reason} (${exitCode})`); });
  }

  /** The app's own window: never left blank. */
  function guard(win) {
    hears = false;
    win.webContents.on("did-start-navigation", (e) => { if (e.isMainFrame && !e.isSameDocument) hears = false; });
    const load = () => { if (!win.isDestroyed()) win.webContents.reload(); };
    win.webContents.on("render-process-gone", (_e, { reason, exitCode }) => {
      if (reason === "clean-exit") return;
      log(`the window ended: ${reason} (${exitCode})`);
      died = [...died.filter((t) => now() - t < SOON), now()];
      if (died.length <= TRIES) return void setImmediate(load);
      died = [];
      void dialog.showMessageBox(win, { type: "warning", message: "Something went wrong", buttons: ["Reload"] }).then(load, load);
    });
    win.webContents.on("unresponsive", () => log("the window does not answer"));
    win.webContents.on("did-fail-load", (_e, code, _why, _url, main) => { if (main && code !== -3) log(`the window's page could not be loaded (${code})`); });
  }

  const wordsOf = (text) => String(text ?? "").trim().slice(0, WORDS);

  return {
    failed, watch, guard,
    /** "Report a Problem..." The window may first have to be made, and its page to load. */
    report() { if (hears) ask(); else asked = true; },
    /** For the window's page (preload.cjs, `trouble`). */
    calls: {
      ready() { hears = true; if (asked) { asked = false; ask(); } },
      tell: (error) => failed("the window's page", error),
      /** What is saved is exactly what was shown last, not what was written since. */
      get: () => { shown = log.read(); return { log: shown, canOpen: Boolean(repository) }; },
      async open(text) {
        const words = wordsOf(text);
        if (!repository || !words) throw new Error("Write what happened.");
        const url = issueUrl(repository, words, version);
        if (!url) throw new Error("That is too long for an issue. Shorten it, or save it.");
        openLink(url);
      },
      /** False when no place was chosen. */
      async save(text) {
        const name = `Mates report ${new Date(now()).toISOString().slice(0, 10)}.txt`;
        const { canceled, filePath } = await dialog.showSaveDialog(window(), { defaultPath: name });
        if (canceled || !filePath) return false;
        await fs.promises.writeFile(filePath, [version, wordsOf(text), shown].filter(Boolean).join("\n\n"));
        return true;
      },
    },
  };
}

/** The Help menu. `items`: what comes before the report. */
const helpMenu = (items, report) => ({ role: "help", submenu: [...items, { label: "Report a Problem…", click: report }] });

module.exports = { createTrouble, helpMenu, issueUrl };
