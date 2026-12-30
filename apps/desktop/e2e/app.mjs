// Starts the real app on its own data, and drives its window the way a person does: by what is on the
// screen, with real mouse presses and typing.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { connect, sleep, targets, until } from "./cdp.mjs";

const HERE = import.meta.dirname, APP = path.resolve(HERE, "..");

export async function openApp({ dir, real = false, shots }) {
  const data = path.join(dir, "data");
  const child = spawn(createRequire(import.meta.url)("electron"), [
    "--inspect=127.0.0.1:0", "-r", path.join(HERE, "stand-ins.cjs"), "--remote-debugging-port=0", // whichever are free when it starts: chosen here, another test could take them first
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", APP,
  ], { cwd: APP, env: { ...process.env, MATES_USER_DATA: data, E2E_DIR: dir, GROK_HOME: path.join(dir, "grok"), E2E_REAL: real ? "1" : "", MATES_MAC_HELPER: path.join(HERE, "stand-in", "wingmate") }, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; for (const s of [child.stdout, child.stderr]) s.on("data", (c) => { out += c; fs.appendFileSync(path.join(dir, "app.log"), c); });
  const gone = new Promise((r) => child.on("exit", r));
  const said = (what, words) => until(what, () => words.exec(out)?.[1], 30000);
  let main, win, port;
  try {
    main = await connect(await said("the main process", /Debugger listening on (ws:\/\/\S+)/));
    port = Number(await said("the window's port", /DevTools listening on ws:\/\/[^:\s]+:(\d+)/));
    await attach();
    // The first start lies over the app (src/first/FirstRun.tsx), and these runs go past it.
    if (await win.run(`localStorage.getItem("first-run") !== "done"`)) {
      await win.run(`localStorage.setItem("first-run", "done"); window.e2eOld = true; setTimeout(() => location.reload()); 0`);
      await until("the window without its first start", () => win.run(`!window.e2eOld && document.readyState === "complete" && document.body.innerText.length > 0`));
    }
  } catch (e) { child.kill("SIGKILL"); throw new Error(`${e.message}\n${out.slice(-2000)}`); }

  async function attach() {
    const t = await until("the window", async () => (await targets(port)).find((t) => t.type === "page" && !/^(https?|about|devtools):/.test(t.url)), 30000);
    win = await connect(t.webSocketDebuggerUrl);
    await win.send("Runtime.enable"); await win.send("Page.enable"); await win.send("Log.enable");
    await until("the window's page", () => win.run("document.readyState === 'complete' && document.body.innerText.length > 0"));
  }
  const inMain = (js) => main.run(`(async () => { const electron = process.mainModule ? process.mainModule.require("electron") : require("electron"); ${js} })()`, { includeCommandLineAPI: true });

  // Something visible, by its words: exact label or text first, then the start of it.
  const FIND = `((want, sel) => {
    const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
    const top = [...document.querySelectorAll("dialog[open]")].pop() || document;
    const all = [...top.querySelectorAll(sel)].filter(seen), name = (e) => (e.getAttribute("aria-label") || e.innerText || e.placeholder || "").trim().replace(/\\s+/g, " ");
    return all.find((e) => name(e) === want) || all.find((e) => name(e).startsWith(want)) || all.find((e) => name(e).includes(want));
  })`;
  const BUTTONS = "button, a, [role=button], [role^=menuitem], [role=tab], [role=option], label, summary";
  /** Where to press, once it keeps still: after a start the lists above it are still filling. */
  async function point(js, what, ms) {
    const at = () => win.run(`(() => { const e = ${js}; if (!e) return null; if (e.disabled) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    return until(what, async () => { const was = await at(); if (!was) return null; await sleep(80); const now = await at(); return now && Math.abs(now.x - was.x) < 1 && Math.abs(now.y - was.y) < 1 ? now : null; }, ms);
  }
  async function press({ x, y }, more = {}) {
    await win.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await win.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1, ...more });
    await win.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1, ...more });
    await sleep(120);
  }
  const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35, Backspace: 8 };
  const ui = {
    port, data, child, inMain,
    log: () => out,
    run: (js) => win.run(js),
    text: () => win.run("document.body.innerText"),
    sees: (t, ms) => until(`the words "${t}"`, () => win.run(`document.body.innerText.includes(${JSON.stringify(t)})`), ms),
    gone: (t, ms) => until(`"${t}" to go away`, () => win.run(`!document.body.innerText.includes(${JSON.stringify(t)})`), ms),
    click: async (t, ms) => press(await point(`${FIND}(${JSON.stringify(t)}, ${JSON.stringify(BUTTONS)})`, `something to press called "${t}"`, ms)),
    clickOn: async (sel, ms) => press(await point(`document.querySelector(${JSON.stringify(sel)})`, sel, ms)),
    async type(sel, text, { replace = false } = {}) {
      await press(await point(`document.querySelector(${JSON.stringify(sel)})`, sel));
      if (replace) await win.run(`document.querySelector(${JSON.stringify(sel)}).select()`);
      await win.send("Input.insertText", { text }); await sleep(60);
    },
    async key(key, modifiers = 0) {
      const k = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: KEYS[key] || key.toUpperCase().charCodeAt(0), modifiers };
      await win.send("Input.dispatchKeyEvent", { type: "keyDown", ...k, ...(key === "Enter" ? { text: "\r" } : {}) }); await win.send("Input.dispatchKeyEvent", { type: "keyUp", ...k }); await sleep(100);
    },
    state: () => win.run("window.api.state()"),
    errors: () => win.heard.filter((m) => m.method === "Runtime.exceptionThrown" || (m.method === "Log.entryAdded" && m.params.entry.level === "error") || (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")).map((m) => m.params.exceptionDetails?.exception?.description || m.params.entry?.text || m.params.args?.map((a) => a.value || a.description).join(" ")),
    /** Pages other than the window's own: mates' browsers and apps. */
    views: async () => (await targets(port)).filter((t) => /^(https?|about):/.test(t.url)),
    async inPage(match, js) { const t = (await ui.views()).find((v) => v.url.includes(match)); if (!t) throw new Error(`No live page at ${match}`); const c = await connect(t.webSocketDebuggerUrl); try { return await c.run(js); } finally { c.close(); } },
    /** Where the native views lie in the window, as the main process has them. */
    native: () => inMain(`return electron.BrowserWindow.getAllWindows().find((w) => w.getTitle() !== "Wingmate").contentView.children.map((v) => ({ url: v.webContents?.getURL(), visible: v.getVisible ? v.getVisible() : null, ...v.getBounds() }))`),
    dark: (on) => inMain(`electron.nativeTheme.themeSource = "${on ? "dark" : "light"}"`),
    /** Done once the page has that size and everything in it stands still, or the next press would go where something was. */
    async size(w, h) { await inMain(`electron.BrowserWindow.getAllWindows().find((w) => w.getTitle() !== "Wingmate").setContentSize(${w}, ${h})`); await until(`a window of ${w} by ${h}`, () => win.run(`innerWidth === ${w} && innerHeight === ${h}`)); await sleep(400); },
    /** The window as it is on the screen, live page included, put together from both. A picture is no check: with the Mac's display off there is none to take. */
    async shot(name) { if (shots) await ui.picture(name).catch((e) => console.log(`      no picture ${name}: ${e.message.split("\n")[0]}`)); },
    async picture(name) {
      await sleep(350);
      const b64 = await inMain(`
        const w = electron.BrowserWindow.getAllWindows().find((w) => w.getTitle() !== "Wingmate"), base = await w.webContents.capturePage(), s = base.getSize(), [cw] = w.getContentSize();
        const parts = [];
        for (const v of w.contentView.children) if (v.webContents && v.webContents !== w.webContents && v.getVisible() && v.getBounds().width > 1) parts.push({ ...v.getBounds(), png: (await v.webContents.capturePage()).toPNG().toString("base64") });
        return JSON.stringify({ png: base.toPNG().toString("base64"), w: s.width, h: s.height, cw, parts });`);
      const p = JSON.parse(b64);
      const png = p.parts.length ? await win.run(`(async () => { const p = ${JSON.stringify(p)}; const load = async (b) => createImageBitmap(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))])); const base = await load(p.png), k = base.width / p.cw, c = new OffscreenCanvas(base.width, base.height), x = c.getContext("2d"); x.drawImage(base, 0, 0); for (const v of p.parts) x.drawImage(await load(v.png), v.x * k, v.y * k, v.width * k, v.height * k); const b = await c.convertToBlob(); return new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result.split(",")[1]); f.readAsDataURL(b); }); })()`) : p.png;
      fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png, "base64"));
    },
    async reattach() { win.close(); await attach(); },
    async quit() {
      await inMain(`setTimeout(() => electron.app.quit(), 300)`).catch(() => {});
      main.close(); // an app being debugged waits for its debugger to leave before it ends
      const code = await Promise.race([gone, sleep(12000).then(() => "stuck")]);
      if (code === "stuck") child.kill("SIGKILL");
      win.close();
      return code;
    },
    kill: () => { child.kill("SIGKILL"); return gone; },
  };
  return ui;
}
