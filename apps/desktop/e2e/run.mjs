// node e2e/run.mjs [mac] [box] [cloud] [pair] [logins] [avatars] [apps] [words of a check's name]...
// Starts the real app on a folder of its own and lives through it as a person would, on stand-ins for
// Claude Code and Codex, so no plan is spent. Build first (bun run build).
//   E2E_SHOTS=folder   keeps pictures of the main moments
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { openApp } from "./app.mjs";
import { sleep, until } from "./cdp.mjs";
import { openDoor, openSite } from "./site.mjs";
import { LETTER } from "./stand-in/plays.mjs";

// The parts run at the same time, each an app with a folder, ports and an unseen window of its own; more than two at once is too much for a small Mac.
const NAMES = ["mac", "box", "cloud", "pair", "logins", "avatars", "apps"], part = process.env.E2E_PART, only = process.argv.slice(2).filter((a) => !NAMES.includes(a));
if (!part) {
  const wanted = NAMES.filter((n) => process.argv.includes(n)), left = wanted.length ? wanted : [...NAMES], children = new Set(); let bad = 0;
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { left.length = 0; for (const c of children) c.kill(s); });
  const one = async () => {
    for (let name; (name = left.shift()); ) {
      const child = spawn(process.execPath, [import.meta.filename, ...only], { env: { ...process.env, E2E_PART: name }, stdio: ["ignore", "pipe", "inherit"] }); children.add(child);
      createInterface({ input: child.stdout }).on("line", (l) => console.log(`${name.padEnd(8)}${l}`));
      if (await new Promise((done) => child.on("close", done))) bad++; children.delete(child);
    }
  };
  await Promise.all([one(), one()]); process.exit(bad ? 1 : 0);
}

const shots = process.env.E2E_SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-e2e-")), site = await openSite();
const plans = (p) => fs.writeFileSync(path.join(dir, "plans.json"), JSON.stringify(p));
const calls = () => { try { return fs.readFileSync(path.join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const BOX = "textarea[aria-label^='Message ']:not([data-home] *)", results = []; // of a chat: the home screen's says the same
let app;

async function check(name, fn) {
  if (only.length && !only.some((o) => name.includes(o)) && !name.startsWith("*")) return;
  if (results.some(([ok, n]) => !ok && n.startsWith("*"))) return; // nothing after a failed beginning says anything
  const t = Date.now();
  try { await fn(); results.push([true, name]); console.log(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); }
  catch (e) { results.push([false, name]); console.log(`FAIL  ${name}\n      ${e.message.split("\n").slice(0, 12).join("\n      ")}`); await app?.shot(`fail-${name.replace(/\W+/g, "-")}`).catch(() => {}); await settle().catch(() => {}); }
}
const say = async (text) => { await app.type(BOX, text); await app.key("Enter"); };
const mate = async (name) => (await app.state()).mates.find((m) => m.name === name);
const chat = async (name) => app.run(`window.api.chat(${JSON.stringify((await mate(name)).id)})`);
const idle = (name, ms = 30000) => until(`${name} to finish`, async () => (await mate(name)).status === "idle", ms);
const need = (ms = 30000) => until("a card that needs the person", async () => { const n = (await app.state()).needs[0]; return n && (await sleep(700), n); }, ms);
const last = async (name) => (await chat(name)).filter((i) => i.kind === "mate").at(-1)?.text;
/** After a failure: nothing left running or open that would spoil the next check. */
async function settle() { await app.run(`(async () => { document.querySelector("dialog[open] [aria-label=Close]")?.click(); document.querySelector("[aria-label='Close settings']")?.click(); for (const m of (await window.api.state()).mates) if (m.status !== "idle") await window.api.stop(m.id).catch(() => {}); })()`); await app.inMain("electron.BrowserWindow.getAllWindows()[0].setMinimumSize(860, 560)"); await app.size(1280, 840);
  for (let i = 0; i < 8 && await app.run("document.querySelectorAll('main [role=tablist][aria-label=Open]').length > 1"); i++) { await app.run("[...document.querySelectorAll('main [role=tablist][aria-label=Open]')].at(-1).querySelector('[role=tab] button').click()"); await sleep(200); } // one pane
}
/** What is live is named in the menu under an app's preview. */
const liveIs = async (words) => { await app.clickOn("button[aria-label^='Shown: ']"); await app.sees(words); await app.key("Escape"); };
/** The dialog for a new mate, and one of its ready-made mates. */
const NAME = "dialog[open] input[aria-label=Name]", ready = () => until("the form", () => app.run(`!!document.querySelector("${NAME}")`));
const pick = async (template) => { await ready(); await app.click("Template"); await app.click(template); await sleep(150); };
/** Where it runs, in the dialogs: what the field says, and picking another. */
const HOST = "dialog[open] button[aria-label^='Host']", host = () => app.run(`document.querySelector("${HOST}").ariaLabel.slice(6)`), hostMenu = () => app.run(`[...document.querySelectorAll("dialog[open] [role=menu] [role=menuitemradio]")].map((b) => b.innerText.trim().split("\\n"))`);
const runAt = async (name) => { await app.clickOn(HOST); await app.click(name); await until(`the host ${name}`, async () => (await host()) === name); };
/** Its chat is the one in front, and stays so once the window has heard of everything. */
async function opened(name) { const box = `textarea[aria-label=${JSON.stringify(`Message ${name}`)}]:not([data-home] *)`; for (const ms of [0, 1500]) { await sleep(ms); await until(`${name}'s chat`, () => app.run(`!!document.querySelector(${JSON.stringify(box)})`)); } }
/** `on`: what to pick under "Model", as [provider, model]; without it, what it says already. */
async function make(template, name, on) { await app.click("New mate"); await pick(template); if (on) await choose(...on, FIELD); await app.type(NAME, name, { replace: true }); await app.click("Create"); await opened(name); }
/** The home screen, which a pane without a tab shows: closes every tab to get there. Its box, the mate it writes to, and another one from its list. */
const HOME_BOX = "[data-home] textarea[aria-label^='Message']", CHOOSER = "[data-home] button[aria-label^='Mate: ']";
const home = async () => { for (let n; (n = (await tabs()).length);) { await app.clickOn("main [role=tab][aria-selected=true] button[aria-label^='Close ']"); await until("a tab to close", async () => (await tabs()).length < n); } await until("the home screen", () => app.run(`!!document.querySelector("${HOME_BOX}")`)); };
const homeBox = () => app.run(`(() => { const b = document.querySelector("${HOME_BOX}"); return b && [b.ariaLabel, b.value]; })()`), homeCards = (verb) => app.run(`[...document.querySelectorAll("[data-home] button[aria-label^='${verb} ']")].map((b) => b.ariaLabel)`);
const mateList = () => app.run(`[...document.querySelectorAll("[role=menu] [role^=menuitem]")].map((b) => b.ariaLabel || b.innerText.trim().split("\\n")[0])`);
const writeTo = async (name) => { await app.clickOn(CHOOSER); await until(`${name} in the list`, () => app.run(`(() => { document.querySelector("[data-e2e]")?.removeAttribute("data-e2e"); const o = [...document.querySelectorAll("[role=menu] [role^=menuitem]")].find((b) => (b.ariaLabel || b.innerText.trim().split("\\n")[0]) === ${JSON.stringify(name)}); o?.setAttribute("data-e2e", ""); return !!o; })()`)); await app.clickOn("[data-e2e]"); };
/** The same for a mate of the cloud alone while nobody is signed in: in place of the box it says Offline, and there is nothing to write in. */
const offline = (name) => until(`${name}'s chat, offline`, () => app.run(`document.querySelector("main [role=tab][aria-selected=true]")?.innerText.trim().endsWith(${JSON.stringify(name)}) && !document.querySelector("${BOX}") && [...document.querySelectorAll("main [data-chat] [role=status]")].some((e) => e.innerText === "Offline")`));
/** One of the tabs of the panel at the right. */
const panel = (tab) => app.clickOn(`aside[aria-label="Side panel"] [aria-label="${tab}"]`);
/** What waits for its turn in the chat in front: last in it and in sight, without a word about it; scrolled away, a pill says how many and brings it back. */
const waiting = async (name, ...words) => {
  const n = words.length, pill = () => app.run(`[...document.querySelectorAll("main [data-chat] button")].some((b) => b.innerText.trim() === "${n} queued")`), scroller = `document.querySelector("main [data-chat] [role=log]").closest(".overflow-y-auto")`;
  const inSight = async () => { const ids = (await chat(name)).filter((i) => i.queued).map((i) => i.id); return ids.length === n && app.run(`(() => { const b = ${scroller}.getBoundingClientRect(), all = [...document.querySelectorAll("main [data-chat] [data-item]")].map((e) => e.dataset.item); return ${JSON.stringify(ids)}.every((id, i) => { const r = document.querySelector('main [data-item="' + id + '"]')?.getBoundingClientRect(); return r && r.height > 0 && r.top >= b.top && r.bottom <= b.bottom && all.at(i - ${n}) === id; }); })()`); };
  await until(`${n} waiting in sight`, inSight); assert.deepEqual((await chat(name)).filter((i) => i.queued).map((i) => i.text), words); await until("no pill while it is in sight", async () => !(await pill()), 2000);
  await app.size(1280, 560); await app.run(`${scroller}.scrollTop = 0`); await until(`the pill "${n} queued"`, pill, 3000); await app.click(`${n} queued`); await until("it in sight again", async () => (await inSight()) && !(await pill()), 3000); await app.size(1280, 840);
};
/** From the "..." menu of the mate in front. */
const more = async (what) => { await app.clickOn("main [aria-label=More]"); await sleep(200); await app.click(what); await sleep(200); };
/** What is open in the window, in order, and which is in front. */
const tabs = () => app.run(`[...document.querySelectorAll("main [role=tab]")].map((t) => [t.innerText.trim().split("\\n").at(-1), t.getAttribute("aria-selected")])`); // over an app's name stands its letter
const cloud = (js) => app.inMain(`const s = global.e2eCloud; ${js}`);
/** The mates of one home, by name. */
const names = async (home) => (await app.state()).mates.filter((m) => m.home === home).map((m) => m.name);
/** A section of the sidebar ("Mates", "Library"): whether it is folded, and pressing its name. */
const folded = (title) => app.run(`document.querySelector("section[aria-label=${title}] button[aria-expanded]")?.ariaExpanded === "false"`);
const fold = (title) => app.clickOn(`section[aria-label=${title}] button[aria-expanded]`);
/** From the + of the Library. */
const add = async (what) => { await app.click("Add to Library"); await app.click(what); };
/** The usage strip at the foot of the window: "Claude34% ChatGPT56%", always in this order. */
const strip = () => app.run(`[...(document.querySelector("footer button[aria-haspopup=dialog]")?.children ?? [])].slice(1).map((e) => e.textContent).join(" ")`);
const used = (words, ms) => until(`the usage strip to say ${words}`, async () => (await strip()).startsWith(words), ms);
/** Settings, by its sidebar: what is in it, a page of it, and out again. */
const inSettings = () => app.run("!!document.querySelector('nav[aria-label=Settings]')");
const settingsPages = () => app.run("[...document.querySelectorAll('nav[aria-label=Settings] section')].map((s) => [s.ariaLabel, ...[...s.querySelectorAll('button')].map((b) => b.innerText.trim())])");
const page = async (title) => { await app.click(title); await until(`the page ${title}`, () => app.run(`document.querySelector("h1")?.innerText === ${JSON.stringify(title)}`)); };
const settings = async (on = true) => { if ((await inSettings()) !== on) await app.key(",", 4); await until(on ? "Settings" : "Settings to close", async () => (await inSettings()) === on); };
const slowCloud = (slow) => fs.writeFileSync(path.join(dir, "cloud.json"), JSON.stringify({ slow }));
const file = async (name, f) => path.join(app.data, "mates", (await mate(name)).id, f);
/** Answers the card of this mate in Activity, by the words on its button. */
async function answer(who, words) {
  await app.run(`[...document.querySelectorAll("nav[aria-label='Needs you'] button")].find((b) => b.innerText.includes(${JSON.stringify(who)}))?.click()`);
  await until(`${who}'s card`, () => app.run(`!!document.querySelector("section[aria-label^='${who}:']")`)); await sleep(700);
  await app.run(`[...document.querySelector("section[aria-label^='${who}:']").querySelectorAll("button")].find((b) => b.innerText.startsWith(${JSON.stringify(words)})).click()`);
}
/** The live page lies exactly over its panel: a mate's Computer, or an app's Preview. */
async function inPanel(match, panel = "Computer") {
  await sleep(500);
  const want = await app.run(`(() => { const r = document.querySelector("section[aria-label=${panel}] [role=group]").getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.right) - Math.round(r.x), height: Math.round(r.bottom) - Math.round(r.y) }; })()`);
  const at = (await app.native()).filter((v) => v.url?.includes(match)), v = at.find((v) => v.visible) || at[0]; assert.ok(v, `no native view at ${match}`); // two mates may be at the same site
  assert.deepEqual({ x: v.x, y: v.y, width: v.width, height: v.height, visible: v.visible }, { ...want, visible: true });
}

const runs = (agent) => calls().filter((c) => c.run === agent), flag = (argv, name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
/** Its row in the sidebar: elsewhere its name may be on the button of its folder. */
const row = async (name) => { await until(`${name}'s row`, () => app.run(`(() => { document.querySelector("[data-e2e]")?.removeAttribute("data-e2e"); const b = [...document.querySelectorAll("section[aria-label=Mates] li button")].find((b) => b.innerText.trim().split("\\n")[0] === ${JSON.stringify(name)}); b?.setAttribute("data-e2e", ""); return !!b; })()`)); return "[data-e2e]"; };
/** In front, and on Claude when it is made. */
const atHand = async (name) => {
  if (!(await mate(name))) { await make("Follow-up", name); await app.run(`window.api.update(${JSON.stringify((await mate(name)).id)}, { agent: "claude" })`); await until(`${name} on Claude`, async () => (await mate(name)).agent === "claude"); }
  await app.clickOn(await row(name)); await opened(name);
};
/** Sends it and waits for the end of that turn, or for a card. */
const ends = async (name, text) => {
  const said = async () => (await chat(name)).filter((i) => i.kind === "user").length, were = await said(); await say(text); await until("it to be sent", async () => (await said()) > were);
  return until("the turn to end or to ask", async () => { const s = await app.state(); return s.needs[0] || (s.mates.find((m) => m.name === name).status === "idle" && "done"); }, 40000);
};
/** The button of the picker: in a chat, and in the dialogs. */
const MODEL = "main button[aria-label^='Model']", FIELD = "dialog[open] button[aria-label^='Model']", PICKER = "[role=dialog][aria-label=Model]", model = (at = MODEL) => app.run(`document.querySelector("${at}").ariaLabel`);
const pickerOpen = () => app.run(`!!document.querySelector("${PICKER}")`);
const picker = async (on = true, at = MODEL) => { if (await pickerOpen() !== on) await (on ? app.clickOn(at) : app.key("Escape")); await until(on ? "the picker" : "the picker to close", async () => (await pickerOpen()) === on); };
/** What is in its list, and in its rail; a provider of the rail, a model of the list, and the button that is there while neither can be used. */
const offered = () => app.run(`[...document.querySelectorAll("${PICKER} [role=option]")].map((o) => o.querySelector(".flex-1").innerText)`), providers = () => app.run(`[...document.querySelectorAll("${PICKER} [role=tab]")].map((t) => t.ariaLabel)`);
const provider = (name) => app.clickOn(`${PICKER} [role=tab][aria-label="${name}"]`);
const option = async (name) => { await until(name, () => app.run(`(() => { document.querySelector("[data-e2e]")?.removeAttribute("data-e2e"); const o = [...document.querySelectorAll("${PICKER} [role=option]")].find((o) => o.querySelector(".flex-1").innerText === ${JSON.stringify(name)}); o?.scrollIntoView({ block: "nearest" }); o?.setAttribute("data-e2e", ""); return !!o; })()`)); await app.clickOn("[data-e2e]"); };
const FIX = `${PICKER} [role=tablist] + div button`, fix = () => app.run(`document.querySelector("${FIX}")?.innerText ?? null`);
const choose = async (from, name, at = MODEL) => { await picker(true, at); await provider(from); await option(name); await until("the picker to close", async () => !(await pickerOpen())); await until(name, async () => (await model(at)).startsWith(`Model: ${name}`)); };
/** With the picker open: the effort by the keyboard, from its first stop. */
const effort = async (steps) => { await app.run(`document.querySelector("${PICKER} [role=slider]").focus()`); await app.key("Home"); await sleep(300); for (let i = 0; i < steps; i++) { await app.key("ArrowRight"); await sleep(300); } };
const fast = () => app.clickOn(`${PICKER} button[aria-pressed]`);
const choice = async (name) => { const { agent, model, effort, fast, approval } = await mate(name); return { agent, model, effort, fast, approval }; };
const MODES = { ask: "Ask for approval", edits: "Accept edits", auto: "Approve for me", full: "Full access" }, modeButton = () => app.run(`[...document.querySelectorAll("main button[aria-haspopup=menu]")].map((b) => b.ariaLabel).find((l) => ${JSON.stringify(Object.values(MODES))}.includes(l))`);
const mode = async (to) => { const now = await modeButton(); if (now === MODES[to]) return; await app.clickOn(`main button[aria-label="${now}"]`); await app.click(MODES[to]); await until(MODES[to], async () => (await modeButton()) === MODES[to]); };
const BAR = "main [role=group][aria-label^='Replying to']", bar = () => app.run(`document.querySelector("${BAR}")?.innerText.replace(/\\s+/g, " ") ?? null`);
const reply = (item) => app.clickOn(`[data-item="${item.id}"] button[aria-label=Reply]`);
const inView = (item) => app.run(`(() => { const e = document.querySelector('[data-item="${item.id}"]'), r = e.getBoundingClientRect(); let s = e.parentElement; while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; const b = s?.getBoundingClientRect(); return !s || (r.bottom > b.top && r.top < b.bottom); })()`);
const toEnd = async (item) => { await app.run(`(() => { let s = document.querySelector('[data-item="${item.id}"]').parentElement; while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; if (s) s.scrollTop = s.scrollHeight; })()`); await sleep(400); };

/** The account at the foot of the sidebar: two pictures, whose button says the person and the workspace. */
const ACCOUNT = "button[aria-label^='Ada Lee, ']", signedIn = () => until("the account in the sidebar", () => app.run(`!!document.querySelector("${ACCOUNT}")`));
const signIn = async () => { const were = await cloud("return s.opened.length"); await app.click("Sign in"); await until("the browser's address", async () => (await cloud("return s.opened.length")) > were); };
const cameBack = async () => { await cloud(`electron.app.emit("open-url", { preventDefault() {} }, s.back())`); await until("the cloud", async () => (await app.state()).cloud.link === "ready"); };

plans({ claude: "out", codex: "missing" });
const start = async () => { app = await openApp({ dir, shots }); await app.inMain("electron.shell.openPath = async (p) => { global.e2eOpened = p; return ''; }"); }; // no Finder window on whoever's Mac this is
const restart = async () => { assert.equal(await app.quit(), 0); await start(); };
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { app?.kill(); process.exit(1); });
await start();

const BEGIN = async () => {
  await check("* first run says what is wrong with each plan, and Check again finds one", async () => {
    await app.sees("What should your mates run on?"); await app.sees("Not signed in"); await app.sees("Not installed"); await app.sees("claude auth login");
    await app.shot("01-first-run-not-ready");
    plans({ claude: "ok", codex: "ok" }); await app.click("Check again"); await until("the ready-made mates", async () => (await homeCards("Make")).includes("Make Follow-up")); await app.gone("What should your mates run on?"); assert.equal((await homeBox())[0], "Message"); await app.shot("03-templates"); await used("Claude34% ChatGPT56%"); // with a plan to run on, the home screen makes the first mate
  });
  await check("* makes a Follow-up mate from its template", async () => {
    await app.click("New mate"); await pick("Follow-up"); await app.shot("04-new-mate");
    await app.click("Create"); await opened("Follow-up"); await app.sees("Who still owes us a reply?"); await app.shot("05-welcome");
    assert.equal((await mate("Follow-up")).agent, "claude");
  });
  await check("* a message gets its reply, drawn as a table", async () => {
    await say("Hello there"); await app.sees("Shall I write to Dana?"); await idle("Follow-up"); await app.shot("06-reply");
    assert.ok(await app.run("!!document.querySelector('.prose table') && !!document.querySelector('.prose strong')"));
    const run = calls().filter((c) => c.run).at(-1);
    assert.ok(run.system.includes("quotes we sent")); assert.ok(run.cwd.endsWith("/files")); assert.deepEqual(run.keys.filter((k) => /KEY|TOKEN/.test(k)), []);
    assert.ok(!run.argv.join(" ").includes("MATES_TOKEN"));
  });
};
const PARTS = {
  async mac() {
    await check("the card shows the exact words, and No sends nothing", async () => {
      await say(`Write to Dana at ${site.url}/mail`);
      const n = await need(); assert.equal(n.kind, "approve"); assert.match(n.title, /Send/); assert.equal(n.site, new URL(site.url).host);
      const values = n.fields.map((f) => f.value); assert.ok(values.includes("dana@hillstreet.example"), JSON.stringify(n.fields)); assert.ok(values.includes(LETTER), JSON.stringify(n.fields));
      await app.sees("dana@hillstreet.example"); await app.sees("If anything is unclear, I am happy to help."); await app.shot("07-needs-you-card");
      await panel("Computer"); await inPanel("/mail"); await app.shot("08-card-and-live-page");
      assert.equal(site.got.length, 0); await app.click("No"); await idle("Follow-up"); await sleep(800);
      assert.equal(site.got.length, 0); assert.match(await last("Follow-up"), /Not sent.*said no/s); await app.sees("You said no");
    });
    await check("the live page follows its panel, and hides under a dialog", async () => {
      await inPanel("/mail"); await app.size(1120, 700); await inPanel("/mail"); await app.shot("09-small-window");
      await app.size(1000, 700); await sleep(500); assert.ok(!(await app.native()).some((v) => v.visible), "the panel stepped aside and its live page did not"); await app.size(1280, 840); await inPanel("/mail");
      await more("Edit"); await sleep(300); assert.equal((await app.native()).find((v) => v.url?.includes("/mail")).visible, false); await app.shot("10-edit-dialog");
      await app.key("Escape"); await inPanel("/mail");
    });
    await check("Yes sends it once, exactly", async () => {
      site.got.length = 0; await say(`Write to Dana at ${site.url}/mail`); await need(); await app.click("Yes, send"); await idle("Follow-up"); await sleep(1000);
      assert.deepEqual(site.got, [{ path: "/send", body: { to: "dana@hillstreet.example", subject: "Quote Q-118", body: LETTER } }]); await app.sees("The reminder to Dana is sent."); await app.shot("11-sent");
    });
    await check("a page that changed after the yes is not pressed", async () => {
      site.got.length = 0; await say(`Write to Dana at ${site.url}/mail`); await need();
      await app.inPage("/mail", `document.getElementById("to").value = "someone@else.example"`); await app.click("Yes, send"); await idle("Follow-up"); await sleep(800);
      assert.equal(site.got.length, 0); assert.match(await last("Follow-up"), /changed after your owner said yes/);
    });
    await check("a form with a tick box waits too, and goes as filled in", async () => {
      site.got.length = 0; await say(`Ask for a quote at ${site.url}/quote`); let n = await need();
      if (/Turn on/.test(n.title)) { await app.click("Yes"); await until("the next card", async () => { const x = (await app.state()).needs[0]; return x && x.id !== n.id && (n = x); }); await sleep(700); }
      assert.match(n.title, /Request quote/); await app.shot("12-quote-card"); await app.run("[...document.querySelectorAll('section button')].find((b) => b.innerText.startsWith('Yes')).click()"); await idle("Follow-up");
      assert.deepEqual(site.got, [{ path: "/quote", body: { company: "Test Office", people: "12", terms: "on" } }]);
    });
    await check("a password box ends in a hand-over", async () => {
      site.got.length = 0; await say(`Sign in at ${site.url}/login`); const n = await need(); assert.equal(n.kind, "takeover"); await app.sees("Sign in to Test Mail"); await app.shot("13-hand-over");
      assert.equal(await app.inPage("/login", "document.getElementById('pw').value"), ""); assert.ok(calls().some((c) => c.tool === "type" && c.error && /password box/.test(c.text)));
      await app.click("I'm done"); await idle("Follow-up"); await app.sees("You handed the computer back.");
    });
    await check("a question with choices is answered", async () => { await say("Which colour?"); await need(); await app.shot("14-question"); await app.click("White"); await idle("Follow-up"); assert.match(await last("Follow-up"), /answered: White/); });
    await check("Stop ends the turn and its process", async () => {
      await say("Take your time"); await app.sees("Working through the list."); await sleep(800); await app.shot("15-working"); await app.click("Stop"); await app.sees("Stopped."); await idle("Follow-up", 6000);
      await sleep(500); const n = calls().length; await sleep(900); assert.equal(calls().length, n, "the agent went on after Stop");
    });
    await check("Stop with a card open answers no", async () => { site.got.length = 0; await say(`Write to Dana at ${site.url}/mail`); await need(); await app.click("Stop"); await idle("Follow-up"); assert.equal((await app.state()).needs.length, 0); assert.equal(site.got.length, 0); });
    await check("a plan that is used up says so", async () => { await say("Break"); await app.sees("You've hit your limit"); await idle("Follow-up"); await app.shot("16-error"); });
    await check("files outside its folder are refused", async () => { await say("Escape"); await idle("Follow-up"); assert.equal(await last("Follow-up"), "true true"); });
    await check("the panel's tabs, each with its own", async () => {
      for (const [tab, shows] of [["Home", "aside h2"], ["Computer", "section[aria-label=Computer]"], ["Routines", "aside [aria-label='Add a routine'], aside button"]]) {
        await panel(tab); await sleep(300); assert.equal(await app.run(`document.querySelector('aside[aria-label="Side panel"] [aria-current=page]').innerText.trim()`), tab); assert.ok(await app.run(`!!document.querySelector(${JSON.stringify(shows)})`), tab); await app.shot(`32-panel-${tab.toLowerCase()}`);
      }
    });
    await check("a second new mate opens its chat, and the first keeps its tab", async () => {
      await make("Office admin", "Desk"); assert.deepEqual((await tabs()).find(([t]) => t === "Desk"), ["Desk", "true"]); assert.ok((await tabs()).some(([t]) => t === "Follow-up"), JSON.stringify(await tabs())); await app.shot("33-second-mate");
      await app.run(`window.api.remove(${JSON.stringify((await mate("Desk")).id)})`); await until("its tab to go", async () => !(await tabs()).some(([t]) => t === "Desk" || !t)); await app.click("Follow-up");
    });
    await check("a new mate half written is still there after closing the dialog", async () => {
      await app.click("New mate"); await ready(); await app.type(NAME, "Half"); await app.key("Escape"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
      await app.click("New mate"); await ready(); assert.equal(await app.run(`document.querySelector("${NAME}").value`), "Half"); await app.run(`document.querySelector("${NAME}").select()`); await app.key("Backspace"); await app.key("Escape"); assert.equal((await app.state()).mates.length, 1);
    });
    await check("a new mate by the keyboard: its face, its host, Escape for one thing at a time, and Cmd Enter", async () => {
      const focused = () => app.run("document.activeElement.ariaLabel || document.activeElement.innerText.trim()"), isOpen = (what) => app.run(`!!document.querySelector("${what}")`), { mac } = await app.state(), were = (await app.state()).mates.length;
      await app.click("New mate"); await ready(); assert.equal(await focused(), "Name"); assert.equal(await host(), "Dynamic"); const order = []; for (let i = 0; i < 6; i++) { await app.key("Tab"); order.push((await focused()).split(/:| to /)[0]); } assert.deepEqual(order, ["Job", "Host", "Model", "Voice", "Listen", "Template"]);
      await app.run(`document.querySelector("${HOST}").focus()`); await app.key("ArrowDown"); assert.deepEqual(await hostMenu(), [["Dynamic"], [mac], ["Mates Cloud", "Sign in"]]); await app.shot("23-host-menu"); await app.key("Escape"); assert.ok(!(await isOpen("[role=menu]")) && await isOpen("dialog[open]"), "Escape closed more than the menu");
      await app.key("ArrowDown"); await app.key("ArrowDown"); await app.key("Enter"); assert.equal(await host(), mac); await app.clickOn("dialog[open] button[aria-label=Face]"); await app.key("Home"); await app.key("ArrowRight"); await app.key("Enter"); assert.equal(await focused(), "Face");
      await app.type(NAME, "Kit"); await app.type("dialog[open] textarea", "Keeps the list."); await app.key("Enter", 4); await opened("Kit"); const made = await mate("Kit"); assert.deepEqual([made.host, made.home, made.face], ["mac", "mac", "koala"]); assert.equal((await app.state()).mates.length, were + 1);
      await app.run(`window.api.remove("${made.id}")`); await until("it to go", async () => !(await mate("Kit"))); await app.click("Follow-up"); await opened("Follow-up");
    });
    await check("two mates at once, and a queued message", async () => {
      await make("Scheduler", "Scheduler"); await app.run(`window.api.update(${JSON.stringify((await mate("Scheduler")).id)}, { agent: "codex" })`);
      await say("Slow 5 on codex"); await sleep(300); await app.click("Follow-up"); await say("Slow 5 first"); await sleep(700); await say("Slow 1 second"); await sleep(300); await say("Slow 1 third");
      await waiting("Follow-up", "Slow 1 second", "Slow 1 third"); await app.shot("17-two-at-once"); assert.deepEqual((await app.state()).mates.map((m) => m.status), ["working", "working"]);
      await until("both", async () => (await app.state()).mates.every((m) => m.status === "idle"), 30000);
      assert.equal(await last("Scheduler"), "Done: Slow 5 on codex"); assert.equal(await last("Follow-up"), "Done: Slow 1 second / Slow 1 third"); assert.ok(calls().some((c) => c.run === "codex"));
    });
    await check("notes: written by the mate, then by the person", async () => {
      const box = "dialog textarea[aria-label=Notes]";
      await app.click("Follow-up"); await say("Remember this"); await idle("Follow-up"); await more("Notes"); await until("the note in the dialog", () => app.run(`document.querySelector("${box}")?.value.includes("Dana prefers short emails.")`)); await app.shot("18-notes");
      await app.type(box, "Never write on Fridays.\n"); await sleep(1200); await app.key("Escape"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
      await say("What do you know?"); await idle("Follow-up"); assert.match(await last("Follow-up"), /Never write on Fridays/); assert.match(await last("Follow-up"), /Dana prefers short emails/);
    });
    await check("a routine made by the mate, and one made by hand and run now", async () => {
      await app.click("Follow-up"); await panel("Routines"); await say("Every weekday at 9"); assert.match((await need()).title, /Add the routine/); await app.sees("Tell me what needs chasing."); await app.click("Yes, go ahead"); await idle("Follow-up"); await until("the routine in the panel", () => app.run("/Weekdays at 0?9:00/.test(document.body.innerText)"));
      await app.click("Add a routine"); await app.type("form[aria-label='Add a routine'] input", "By hand"); await app.type("form[aria-label='Add a routine'] textarea", "Look at the invoices."); await app.shot("19-routine-form"); await app.click("Save"); await until("the other one", () => app.run("/Every day at 0?9:00/.test(document.body.innerText)"));
      await app.click("Run By hand now"); await app.sees("Routine done: By hand."); await idle("Follow-up"); await app.shot("20-routines");
    });
    await check("a routine that falls due runs by itself, once", async () => {
      const f = await file("Follow-up", "routines.json"), list = JSON.parse(fs.readFileSync(f)); list[0].nextAt = Date.now() + 1000; fs.writeFileSync(f, JSON.stringify(list));
      await until("the routine to run", async () => (await chat("Follow-up")).some((i) => i.text === "Routine done: Morning check."), 45000); await idle("Follow-up"); assert.ok(JSON.parse(fs.readFileSync(f))[0].nextAt > Date.now() + 60000);
    });
    await check("a routine missed while the Mac slept runs as it wakes", async () => {
      const f = await file("Follow-up", "routines.json"), list = JSON.parse(fs.readFileSync(f)), ran = (await chat("Follow-up")).filter((i) => i.text === "Routine done: By hand.").length;
      list[1].nextAt = Date.now() - 86400000; fs.writeFileSync(f, JSON.stringify(list)); await app.inMain("electron.powerMonitor.emit('resume')");
      await until("the routine to run at once", async () => (await chat("Follow-up")).filter((i) => i.text === "Routine done: By hand.").length === ran + 1, 5000); await idle("Follow-up");
    });
    await check("two mates in their browsers at once: badge, notices, and each answer to its own", async () => {
      site.got.length = 0; await app.inMain("global.e2eNotices.length = 0");
      await app.click("Follow-up"); await say(`Write to Dana at ${site.url}/mail`); await app.click("Scheduler"); await say(`Ask for a quote at ${site.url}/quote`);
      await until("both cards", async () => (await app.state()).needs.length === 2, 40000); await sleep(700);
      let cards = (await app.state()).needs; const tick = cards.find((n) => /Turn on/.test(n.title)); if (tick) { await app.run(`window.api.answer("${tick.id}", { yes: true })`); await until("the quote's card", async () => (cards = (await app.state()).needs).length === 2 && !cards.some((n) => n.id === tick.id)); }
      const f = cards.find((n) => /Send/.test(n.title)), s = cards.find((n) => /quote/.test(n.title)); assert.equal(f.mateId, (await mate("Follow-up")).id); assert.equal(s.mateId, (await mate("Scheduler")).id); assert.ok(!JSON.stringify(s).includes("dana@"));
      assert.equal(await app.inMain("return electron.app.dock.getBadge()"), "2"); const said = await app.inMain("return global.e2eNotices.map((n) => n.title)"); assert.ok(said.includes("Follow-up needs you") && said.includes("Scheduler needs you"), String(said));
      await app.click("Activity"); await sleep(700); await app.shot("31-two-need-you");
      const card = async (who) => { await app.run(`[...document.querySelectorAll("nav[aria-label='Needs you'] button")].find((b) => b.innerText.includes(${JSON.stringify(who)}))?.click()`); await until(`${who}'s card`, () => app.run(`!!document.querySelector("section[aria-label^='${who}:']")`)); await sleep(700); };
      await card("Follow-up"); await app.run(`document.querySelector("section[aria-label^='Follow-up:']").querySelectorAll("button").forEach((b) => b.innerText === "No" && b.click())`); await until("one card less", async () => (await app.state()).needs.length === 1); assert.equal(await app.inMain("return electron.app.dock.getBadge()"), "1"); await sleep(900); assert.equal(site.got.length, 0);
      await card("Scheduler"); await app.run(`[...document.querySelector("section[aria-label^='Scheduler:']").querySelectorAll("button")].find((b) => b.innerText.startsWith("Yes")).click()`); await idle("Scheduler"); await idle("Follow-up"); assert.deepEqual(site.got.map((g) => g.path), ["/quote"]); await sleep(300); assert.equal(await app.inMain("return electron.app.dock.getBadge()"), "");
    });
    await check("a notice opens its mate, also with the window closed", async () => {
      await app.click("Follow-up"); await app.inMain("global.e2eNotices.length = 0"); await app.click("Scheduler"); await say("Slow 1 notice"); await app.click("Follow-up"); await idle("Scheduler");
      await app.inMain("electron.BrowserWindow.getAllWindows()[0].close()"); await until("its notice", () => app.inMain("return global.e2eNotices.some((n) => n.title === 'Scheduler')")); await app.inMain("global.e2eNotices.find((n) => n.title === 'Scheduler').click()"); await app.reattach(); await app.sees("Done: Slow 1 notice"); await app.click("Follow-up");
    });
    await check("notifications: macOS is asked after the first message, one it refuses is known, and Off is kept", async () => {
      assert.ok(await app.inMain("return global.e2eAsked") > 0);
      await app.inMain("global.e2eBlocked = true; global.e2eNotices.length = 0"); await say("Slow 1 refused"); await idle("Follow-up"); await until("the refused one", () => app.inMain("return global.e2eNotices.length === 1"));
      assert.deepEqual((await app.state()).notifications, { mode: "all", blocked: true });
      await app.run("window.api.setNotifications('off')"); await app.inMain("global.e2eBlocked = false; global.e2eNotices.length = 0"); await say("Slow 1 quiet"); await idle("Follow-up"); await sleep(3500);
      assert.equal(await app.inMain("return global.e2eNotices.length"), 0); assert.equal(JSON.parse(fs.readFileSync(path.join(app.data, "settings.json"), "utf8")).notifications, "off");
      await app.run("window.api.setNotifications('all')");
    });
    await check("dark mode", async () => { await app.dark(true); await app.sees("Follow-up"); await panel("Computer"); await sleep(400); await app.shot("21-dark-chat"); await app.click("New mate"); await ready(); await app.click("Template"); await app.shot("22-dark-templates"); await app.key("Escape"); await app.dark(false); await app.key("Escape"); await app.click("Follow-up"); });
    await check("closing the window and opening it again, with a mate at work", async () => {
      await say("Slow 4 while closed"); await sleep(600); await app.inMain("electron.BrowserWindow.getAllWindows()[0].close()"); await sleep(1000); assert.equal(await app.inMain("return electron.BrowserWindow.getAllWindows().length"), 0);
      await app.inMain("electron.app.emit('activate')"); await app.reattach(); await until("the reply", async () => (await last("Follow-up")) === "Done: Slow 4 while closed"); await app.sees("Done: Slow 4 while closed"); await panel("Computer"); await inPanel("127.0.0.1"); await app.shot("23-reopened");
    });
    await check("home: a message to another mate picked there opens its chat, and it answers", async () => {
      await atHand("Scheduler"); await atHand("Follow-up"); await ends("Follow-up", "Good morning"); await home(); await until("the mate used last", async () => (await homeBox())[0] === "Message Follow-up"); assert.equal(await app.run(`document.querySelector("${CHOOSER}").ariaLabel`), "Mate: Follow-up"); await app.shot("96-home");
      await app.type(HOME_BOX, "Good evening"); await app.clickOn(CHOOSER); const list = await until("the list", async () => { const l = await mateList(); return l.length && l; }); assert.deepEqual([...list].sort(), [...(await app.state()).mates.map((m) => m.name), "New mate"].sort()); await app.shot("97-home-mates"); await app.key("Escape");
      const were = (await chat("Follow-up")).length; await writeTo("Scheduler"); await until("the other mate, with the words still there", async () => JSON.stringify(await homeBox()) === '["Message Scheduler","Good evening"]'); await app.clickOn(HOME_BOX); await app.key("Enter"); await opened("Scheduler"); await app.sees("You said: Good evening"); await idle("Scheduler");
      assert.deepEqual((await chat("Scheduler")).filter((i) => i.kind === "user").at(-1).text, "Good evening"); assert.equal(await last("Scheduler"), "You said: Good evening"); assert.equal((await chat("Follow-up")).length, were); assert.deepEqual(await tabs(), [["Scheduler", "true"]]); assert.equal(await app.run("!!document.querySelector('[data-home]')"), false);
      await home(); await until("the mate used last", async () => (await homeBox())[0] === "Message Scheduler"); assert.equal((await homeBox())[1], "");
    });
    await check("home: a card opens its mate", async () => {
      await atHand("Scheduler"); await atHand("Follow-up"); await home(); const cards = await homeCards("Open"); assert.ok(cards.includes("Open Follow-up") && cards.includes("Open Scheduler") && cards.length <= 4, JSON.stringify(cards)); assert.deepEqual(await homeCards("Make"), []);
      for (const name of ["Scheduler", "Follow-up"]) { await app.clickOn(`[data-home] button[aria-label="Open ${name}"]`); await opened(name); assert.deepEqual(await tabs(), [[name, "true"]]); await home(); }
    });
    // The last two take every mate away.
    const nobody = async () => { for (const m of (await app.state()).mates) await app.run(`window.api.remove(${JSON.stringify(m.id)})`); await until("no mates", async () => (await app.state()).mates.length === 0 && (await tabs()).length === 0); await until("the box", async () => (await homeBox())?.[0] === "Message"); };
    await check("home: with no mates its words open the new mate's window, come back when that is closed, and are its first message", async () => {
      await nobody(); const cards = await until("the ready-made ones", async () => { const c = await homeCards("Make"); return c.length && c; }); assert.ok(cards.includes("Make Office admin"), JSON.stringify(cards)); assert.deepEqual(await homeCards("Open"), []); await app.shot("98-home-no-mates");
      const closed = () => until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')")), words = "Order six desk lamps";
      await app.type(HOME_BOX, words); await app.key("Enter"); await ready(); await app.key("Escape"); await closed(); await until("the words to come back", async () => (await homeBox())[1] === words); assert.equal((await app.state()).mates.length, 0);
      await app.clickOn(HOME_BOX); await app.key("Enter"); await pick("Office admin"); await app.type(NAME, "Lin", { replace: true }); await app.click("Create"); await opened("Lin"); await app.sees(`You said: ${words}`); await idle("Lin");
      assert.deepEqual((await chat("Lin")).filter((i) => i.kind === "user").map((i) => i.text), [words]); assert.equal(await last("Lin"), `You said: ${words}`); await app.shot("99-home-first-message");
      // Made by a card, with nothing written: nothing is sent, and the words above are not sent again.
      await app.run(`window.api.remove(${JSON.stringify((await mate("Lin")).id)})`); await until("home again", async () => (await homeBox())?.[0] === "Message"); assert.equal((await homeBox())[1], "");
      await app.clickOn("[data-home] button[aria-label='Make Office admin']"); await ready(); await until("the ready-made name", () => app.run(`document.querySelector("${NAME}").value === "Office admin"`)); await app.click("Create"); await opened("Office admin"); assert.deepEqual((await chat("Office admin")).filter((i) => i.kind === "user"), []);
    });
    await check("home: with nothing to run on the words stay, and the new mate's window opens with them once there is", async () => {
      await nobody(); plans({ claude: "out", codex: "missing" }); await restart(); await app.sees("What should your mates run on?"); const words = "Count the chairs"; await app.type(HOME_BOX, words); await app.key("Enter"); await sleep(700);
      assert.equal(await app.run("!!document.querySelector('dialog[open]')"), false); assert.equal((await homeBox())[1], words); await app.shot("100-home-nothing-to-run-on");
      plans({ claude: "ok", codex: "ok" }); await app.click("Check again"); await ready(); await pick("Office admin"); await app.click("Create"); await opened("Office admin"); await app.sees(`You said: ${words}`); await idle("Office admin"); assert.deepEqual((await chat("Office admin")).filter((i) => i.kind === "user").map((i) => i.text), [words]);
    });
  },
  async box() {
    await check("prompt box: a reply names what it answers, goes with those words, and is kept with its chat", async () => {
      await atHand("Pia"); await ends("Pia", "Hello there"); const [asks, answer] = (await chat("Pia")).filter((i) => ["user", "mate"].includes(i.kind)); for (const n of [1, 2, 3, 4, 5]) await ends("Pia", `Line ${n}\n\n\n\nof some length`);
      await reply(answer); await until("the reply bar", bar); assert.match(await bar(), /^Replying to Pia Hello\./); assert.ok(await app.run(`document.activeElement.matches("${BOX}")`), "the box has not the keyboard"); await app.shot("50-reply-bar");
      await toEnd(answer); assert.equal(await inView(answer), false, "the chat is too short to try the arrow"); await app.clickOn(`${BAR} [title="Show the message"]`); await until("the message to come into view", () => inView(answer));
      await app.clickOn(`${BAR} [aria-label="Cancel the reply"]`); await until("the bar to go", async () => !(await bar())); await reply(asks); await until("the reply bar", bar); assert.match(await bar(), /^Replying to your message Hello there/); await app.type(BOX, "half"); await app.key("Escape"); await until("the bar to go", async () => !(await bar())); assert.equal(await app.run(`document.querySelector("${BOX}").value`), "half"); await app.type(BOX, "", { replace: true }); await app.key("Backspace");
      await reply(answer); await until("the reply bar", bar); await app.click("Follow-up"); await opened("Follow-up"); assert.equal(await bar(), null); await app.click("Pia"); await opened("Pia"); assert.match(await bar(), /^Replying to Pia/);
      await ends("Pia", "Yes, today"); assert.equal(await bar(), null); const { prompt } = runs("claude").at(-1); assert.match(prompt, /\(In reply to your earlier message:\)\n> Hello\. \*\*Three\*\*/); assert.match(prompt, /\n\nYes, today$/);
      const sent = (await chat("Pia")).filter((i) => i.kind === "user").at(-1); assert.deepEqual([sent.text, sent.reply.id, sent.reply.kind], ["Yes, today", answer.id, "mate"]); const quote = `[data-item="${sent.id}"] button[title="Show the message"]`; assert.match(await app.run(`document.querySelector(${JSON.stringify(quote)}).innerText`), /Replied to Pia/); await app.shot("51-replied");
      await toEnd(answer); await app.clickOn(quote); await until("the message to come into view", () => inView(answer));
    });
    // What each mode lets through: writing where the mate works, what leaves, and what is asked in every mode but the last.
    const THINGS = [["a routine", () => "Every weekday at 9", "edits auto full"], ["a message", () => `Write to Dana at ${site.url}/mail`, "auto full", "/send"], ["a deletion", () => `Press "Delete the draft" at ${site.url}/desk`, "full", "/did/delete"], ["a payment", () => `Press "Pay EUR 40" at ${site.url}/desk`, "full", "/did/pay"], ["an invitation", () => `Press "Invite Omar as an editor" at ${site.url}/desk`, "full", "/did/access"]];
    for (const to of Object.keys(MODES)) await check(`prompt box: "${MODES[to]}" asks for what it should, and says what went through`, async () => {
      await atHand("Pia"); await mode(to); await until("the mode to be kept", async () => (await mate("Pia")).approval === to); if (to === "ask") { await app.clickOn(`main button[aria-label="${MODES[to]}"]`); await sleep(200); await app.shot("52-approval-menu"); await app.key("Escape"); }
      const id = JSON.stringify((await mate("Pia")).id), planned = async () => (await app.run(`window.api.routines(${id})`)).length;
      for (const [what, words, free, path] of THINGS) {
        const lets = free.split(" ").includes(to), had = await planned(), before = (await chat("Pia")).length; site.got.length = 0; const n = await ends("Pia", words());
        if (lets) assert.equal(n, "done", `${what} was asked about: ${n.title}`); else { assert.notEqual(n, "done", `${what} went through without a yes`); assert.equal(n.kind, "approve"); await sleep(700); await app.key("Enter"); await sleep(300); assert.equal(site.got.length, 0, `${what}: a bare Enter said yes`); await app.click("No"); await idle("Pia"); }
        await sleep(400); assert.deepEqual(site.got.map((g) => g.path), lets && path ? [path] : [], what); if (!path) assert.equal((await planned()) - had, lets ? 1 : 0, what);
        const steps = (await chat("Pia")).slice(before).filter((i) => i.kind === "step").map((i) => i.text); if (lets && path) assert.ok(steps.some((s) => /, without asking$/.test(s)), `${what}: ${JSON.stringify(steps)}`); else assert.ok(!steps.some((s) => /without asking/.test(s)), what);
      }
      assert.equal(/lets you finish what they asked for/.test(runs("claude").at(-1).system), to === "auto" || to === "full"); await app.shot(`53-mode-${to}`);
      if (to === "full") {
        const n = await ends("Pia", "Which colour?"); assert.equal(n.kind, "question"); await sleep(700); await app.click("White"); await idle("Pia"); assert.match(await last("Pia"), /answered: White/);
        assert.equal((await ends("Pia", `Sign in at ${site.url}/login`)).kind, "takeover"); assert.equal(await app.inPage("/login", "document.getElementById('pw').value"), ""); await sleep(700); await app.click("I'm done"); await idle("Pia"); await mode("ask");
      }
    });
    await check("prompt box: an answered message that is gone is said to be gone", async () => {
      await atHand("Pia"); await ends("Pia", "Hello for now"); const answer = (await chat("Pia")).filter((i) => i.kind === "mate").at(-1); await reply(answer); await until("the reply bar", bar); await ends("Pia", "Thanks"); const sent = (await chat("Pia")).filter((i) => i.kind === "user").at(-1); assert.equal(sent.reply.id, answer.id);
      const there = await file("Pia", "chat.json"); assert.equal(await app.quit(), 0); fs.writeFileSync(there, JSON.stringify(JSON.parse(fs.readFileSync(there, "utf8")).filter((i) => i.id !== answer.id))); await start(); await atHand("Pia");
      await app.clickOn(`[data-item="${sent.id}"] button[title="Show the message"]`); await app.sees("That message is not in this chat any more."); await app.shot("61-answered-gone");
    });
    await check("prompt box: the menu and the picker stay beside a live page, which stays in sight", async () => {
      await atHand("Pia"); await mode("ask"); await panel("Computer"); if ((await ends("Pia", `Write to Dana at ${site.url}/mail`)) !== "done") { await sleep(700); await app.click("No"); await idle("Pia"); } await inPanel("/mail");
      const apart = async (what) => { await sleep(300); const v = (await app.native()).find((v) => v.visible && v.url?.includes("/mail")); assert.ok(v, `the live page went away for ${what}`); const r = await app.run(`(() => { const r = document.querySelector("main ${what}").getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: innerWidth, h: innerHeight }; })()`); assert.ok(r.r <= v.x || r.l >= v.x + v.width, `${what} lies under the live page: ${JSON.stringify([r, v])}`); assert.ok(r.l >= 0 && r.t >= 0 && r.r <= r.w && r.b <= r.h, `${what} leaves the window: ${JSON.stringify(r)}`); };
      await picker(); await apart(PICKER); await app.shot("62-picker-beside-page"); await picker(false); await app.clickOn(`main button[aria-label="${MODES.ask}"]`); await apart("[role=menu]"); await app.shot("63-menu-beside-page"); await app.key("Escape"); await inPanel("/mail");
    });
    await check("prompt box: in a narrow pane everything has its place", async () => {
      await atHand("Pia"); await choose("Claude Code", "Big 5"); await picker(); await effort(3); await picker(false); await app.click("Open Follow-up beside"); await opened("Follow-up"); await app.inMain("electron.BrowserWindow.getAllWindows()[0].setMinimumSize(400, 400)"); await app.size(728, 640); await sleep(500); // narrower than a person can make it, as when they drag the line between two panes
      const boxes = () => app.run(`[...document.querySelectorAll("main [data-chat]")].map((c) => { const f = c.querySelector("textarea").parentElement, b = f.getBoundingClientRect(); return { width: Math.round(c.getBoundingClientRect().width), box: [b.left, b.right], over: f.scrollWidth > f.clientWidth, parts: [...f.querySelectorAll("button, [role=img]")].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [e.ariaLabel, r.left, r.right, r.top, r.bottom]; }) }; })`);
      const all = await boxes(); assert.equal(all.length, 2); console.log(`      panes ${all.map((b) => b.width).join(" and ")} px wide`); await app.shot("64-narrow");
      for (const { width, box, over, parts } of all) { assert.ok(width <= 364, `${width} px`); assert.ok(!over, "something sticks out of the box"); for (const [i, [n, l, r, t, b]] of parts.entries()) { assert.ok(l >= box[0] && r <= box[1], `${n} is outside`); for (const [m, l2, r2, t2, b2] of parts.slice(i + 1)) assert.ok(r <= l2 + 0.5 || r2 <= l + 0.5 || b <= t2 + 0.5 || b2 <= t + 0.5, `${n} lies over ${m}`); } }
      for (const i of [0, 1]) { await app.run(`document.querySelectorAll("${MODEL}")[${i}].click()`); const at = () => app.run(`(() => { const r = document.querySelector("${PICKER}")?.getBoundingClientRect(); return r ? [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom] : null; })()`), r = await until("the picker to stand still", async () => { const was = await at(); await sleep(200); const now = await at(); return was && String(was) === String(now) && now; }); assert.ok(r.every((n) => n >= 0), `the picker leaves the window: ${r}`); await app.shot(`65-narrow-picker-${i + 1}`); await app.key("Escape"); await until("the picker to close", async () => !(await pickerOpen())); }
      await app.inMain("electron.BrowserWindow.getAllWindows()[0].setMinimumSize(860, 560)"); await app.size(1280, 840); await app.clickOn("main [aria-label='Close Follow-up']"); await until("one pane", () => app.run("document.querySelectorAll('main [data-chat]').length === 1"));
    });
    await check("prompt box: the picker has what each plan offers, and what needs a newer tool cannot be picked", async () => {
      await atHand("Pia"); const was = (await mate("Pia")).model; assert.match(await model(), /^Model: Big 5/); await picker(); assert.deepEqual(await providers(), ["Mates", "Claude Code", "Codex"]); assert.deepEqual(await offered(), ["Big 5", "Small 4", "First 1", "Next 6"]); await app.sees("Requires Claude Code 9.9.0+"); await app.sees("Older"); await app.shot("54-model-picker");
      await option("Next 6"); assert.ok(await app.run(`!!document.querySelector("${PICKER}")`)); assert.equal((await mate("Pia")).model, was);
      await app.run("navigator.clipboard.writeText = async (t) => { window.e2eCopied = t; }"); await app.clickOn(`${PICKER} button[title="claude update"]`); assert.equal(await app.run("window.e2eCopied"), "claude update"); // not the clipboard of whoever's Mac this is
      await provider("Codex"); assert.deepEqual(await offered(), ["Wide 7", "Slim 7"]); const find = `${PICKER} input`; await app.type(find, "small"); assert.deepEqual(await offered(), ["Small 4"]); await app.type(find, "codex", { replace: true }); assert.deepEqual(await offered(), ["Wide 7", "Slim 7"]); await app.type(find, "zzz", { replace: true }); await app.sees("Nothing found"); await picker(false); assert.ok(await app.run(`document.activeElement === document.querySelector("${MODEL}")`), "the keyboard is not back at the button");
    });
    await check("prompt box: effort and Fast count from the next turn, and fall away on a model without them", async () => {
      await atHand("Pia"); await choose("Claude Code", "Big 5"); await picker(); await effort(3); await until("the effort", async () => (await mate("Pia")).effort === "xhigh"); await fast(); await until("Fast", async () => (await mate("Pia")).fast === true); await app.shot("55-effort-and-fast"); await picker(false); assert.equal(await model(), "Model: Big 5, Extra high, Fast");
      await say("Slow 4 first"); await sleep(1000); await picker(); await effort(4); await until("the effort", async () => (await mate("Pia")).effort === "max"); await picker(false); await idle("Pia"); await ends("Pia", "And now?");
      const [a, b] = runs("claude").slice(-2).map((r) => r.argv); assert.deepEqual([flag(a, "--model"), flag(a, "--effort"), flag(a, "--settings")], ["default", "xhigh", '{"fastMode":true}']); assert.equal(flag(b, "--effort"), "max");
      await until("how full it is", () => app.run("!!document.querySelector('main [role=img][aria-label=\"25% full, 50,000 of 200,000 tokens\"]')"));
      await choose("Claude Code", "Small 4"); assert.deepEqual([(await mate("Pia")).effort, (await mate("Pia")).fast], [undefined, undefined]); await picker(); assert.equal(await app.run(`!!document.querySelector("${PICKER} button[aria-pressed]")`), false); await app.shot("56-small-model"); await picker(false); await ends("Pia", "And on this one?");
      const c = runs("claude").at(-1).argv; assert.deepEqual([flag(c, "--model"), flag(c, "--effort"), flag(c, "--settings")], ["small", null, null]);
      await choose("Claude Code", "First 1"); await picker(); assert.equal(await app.run(`!!document.querySelector("${PICKER} [role=slider]")`), false); await picker(false); await choose("Claude Code", "Big 5"); assert.equal(await model(), "Model: Big 5"); // what was lost does not come back by itself
    });
    await check("prompt box: moving to a model of the other plan goes on with the conversation there", async () => {
      await atHand("Pia"); await choose("Codex", "Wide 7"); assert.equal((await mate("Pia")).agent, "codex"); await picker(); await effort(0); await until("the effort", async () => (await mate("Pia")).effort === "low"); await fast(); await until("Fast", async () => (await mate("Pia")).fast === true); await picker(false); await ends("Pia", "Still there?");
      const r = runs("codex").at(-1); assert.deepEqual(r.on, { model: "stand-in-wide", effort: "low", serviceTier: "priority" }); assert.match(r.prompt, /Hello there|And on this one/); await until("how full it is", () => app.run("!!document.querySelector('main [role=img][aria-label^=\"10% full\"]')"));
      await picker(); await fast(); await until("Fast off", async () => !(await mate("Pia")).fast); await picker(false); await ends("Pia", "And without it?"); assert.deepEqual(runs("codex").at(-1).on, { model: "stand-in-wide", effort: "low", serviceTier: null });
    });
    await check("prompt box: the mode, model, effort and Fast of each mate are there after a restart, and used", async () => {
      await atHand("Quin"); await choose("Codex", "Slim 7"); await picker(); await effort(1); await until("the effort", async () => (await mate("Quin")).effort === "medium"); await picker(false); await mode("edits");
      await atHand("Pia"); await choose("Claude Code", "Big 5"); await picker(); await effort(3); await fast(); await until("Fast", async () => (await mate("Pia")).fast === true); await picker(false); await mode("auto"); const want = { Pia: await choice("Pia"), Quin: await choice("Quin") };
      assert.deepEqual(want, { Pia: { agent: "claude", model: "big", effort: "xhigh", fast: true, approval: "auto" }, Quin: { agent: "codex", model: "stand-in-slim", effort: "medium", fast: undefined, approval: "edits" } });
      await restart(); await atHand("Pia"); await until("the models", async () => (await model()) === "Model: Big 5, Extra high, Fast"); assert.equal(await modeButton(), MODES.auto); for (const n of ["Pia", "Quin"]) assert.deepEqual(await choice(n), want[n]); if ((await chat("Pia")).some((i) => i.reply)) assert.ok(await app.run("!!document.querySelector('main [data-item] button[title=\"Show the message\"]')"), "the quote above the reply is gone"); await app.shot("57-after-restart");
      site.got.length = 0; assert.equal(await ends("Pia", `Write to Dana at ${site.url}/mail`), "done"); assert.equal(site.got.length, 1); const { argv } = runs("claude").at(-1); assert.deepEqual([flag(argv, "--effort"), flag(argv, "--settings")], ["xhigh", '{"fastMode":true}']);
      await atHand("Quin"); assert.equal(await model(), "Model: Slim 7, Medium"); assert.equal(await modeButton(), MODES.edits); await ends("Quin", "Good morning"); assert.deepEqual(runs("codex").at(-1).on, { model: "stand-in-slim", effort: "medium", serviceTier: null });
    });
    await check("prompt box: tools too old to list anything run as they always did, and the choice comes back with them", async () => {
      await atHand("Quin"); await atHand("Pia"); await choose("Claude Code", "Big 5"); await picker(); await effort(1); await until("the effort", async () => (await mate("Pia")).effort === "medium"); await picker(false); const was = await model(); plans({ claude: "ok", codex: "ok", models: "old" }); await restart(); await atHand("Pia"); await until("the lists to be gone", async () => (await model()) === "Model: Claude"); await sleep(1500); assert.equal(await model(), "Model: Claude");
      await picker(); assert.deepEqual(await offered(), ["Claude"]); assert.equal(await app.run(`!!document.querySelector("${PICKER} [role=slider], ${PICKER} button[aria-pressed]")`), false); await app.shot("58-too-old"); await picker(false); await ends("Pia", "All well?"); const { argv } = runs("claude").at(-1); assert.deepEqual(["--model", "--effort", "--settings"].filter((f) => argv.includes(f)), []);
      await app.run(`window.api.update(${JSON.stringify((await mate("Quin")).id)}, { agent: "codex" })`); await atHand("Quin"); assert.equal(await model(), "Model: ChatGPT"); await ends("Quin", "And you?"); assert.deepEqual(runs("codex").at(-1).on, {});
      plans({ claude: "ok", codex: "ok" }); await restart(); await atHand("Pia"); await until("its choice again", async () => (await model()) === was);
    });
    await check("prompt box: a plan that is signed out says so in the picker, and leads to where it is put right", async () => {
      await atHand("Pia"); await choose("Claude Code", "Big 5"); plans({ claude: "ok", codex: "out" }); await restart(); await atHand("Pia"); await until("the plan to be seen", async () => (await app.state()).agents?.codex.ok === false); await picker(); await provider("Codex"); assert.deepEqual([await offered(), await fix()], [[], "Sign in"]); await app.shot("66-plan-signed-out");
      await app.clickOn(FIX); assert.equal((await mate("Pia")).agent, "claude"); await until("the page Plans", () => app.run(`document.querySelector("h1")?.innerText === "Plans"`)); await settings(false); plans({ claude: "ok", codex: "ok" }); await restart(); await atHand("Pia");
    });
    await check("prompt box: signed out, Mates in the picker is the way in, and its models are there after", async () => {
      await atHand("Pia"); await picker(); await provider("Mates"); assert.deepEqual([await offered(), await fix()], [[], "Sign in"]); await app.shot("70-casuro-signed-out"); const were = await cloud("return s.opened.length"); await app.clickOn(FIX); assert.ok(!(await pickerOpen()));
      await until("the browser's address", async () => (await cloud("return s.opened.length")) > were); await picker(); await provider("Mates"); assert.equal(await fix(), "Open the sign-in again"); await picker(false); await cameBack(); await signedIn();
      await until("the models", async () => (await app.state()).cloud.models.length); await picker(); await provider("Mates"); assert.deepEqual([await offered(), await fix()], [["Auto-mate"], null]); await app.shot("71-casuro-models"); await picker(false); assert.equal((await mate("Pia")).agent, "claude");
    });
    await check("prompt box: the search goes over Casuro, Claude Code and Codex, and picks by the keyboard", async () => {
      const were = await cloud(`return s.db["mates/index:modelOptions"]`), find = `${PICKER} input`; await cloud(`s.set("mates/index:modelOptions", [...s.db["mates/index:modelOptions"], { id: "openai/wide", label: "Wide cloud", provider: "openai" }])`); await until("the new model", async () => (await app.state()).cloud.models.length === 2);
      await atHand("Pia"); await picker(); await app.type(find, "wide"); assert.deepEqual(await offered(), ["Wide cloud", "Wide 7"]); await app.sees("Codex"); await app.shot("72-search-all"); await app.type(find, "casuro", { replace: true }); assert.deepEqual(await offered(), ["Auto-mate", "Wide cloud"]);
      await app.type(find, "wide", { replace: true }); await app.key("ArrowDown"); await app.key("Enter"); await until("the pick", async () => (await model()) === "Model: Wide 7, Medium" || (await model()).startsWith("Model: Wide 7")); assert.equal((await mate("Pia")).agent, "codex"); await choose("Claude Code", "Big 5"); await cloud(`s.set("mates/index:modelOptions", ${JSON.stringify(were)})`);
    });
    await check("Runs on: a new mate takes its model, effort and Fast from the picker, and the next starts from the same model", async () => {
      await app.click("New mate"); await pick("Follow-up"); await picker(true, FIELD); await sleep(300); await app.shot("73-runs-on");
      const r = await app.run(`(() => { const p = document.querySelector("${PICKER}"), r = p.getBoundingClientRect(); return { in: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, seen: [[r.left + 60, r.top + 10], [r.right - 10, r.bottom - 10], [r.left + 60, r.bottom - 10]].every(([x, y]) => p.contains(document.elementFromPoint(x, y))) }; })()`); assert.deepEqual(r, { in: true, seen: true });
      assert.deepEqual(await providers(), ["Mates", "Claude Code", "Codex"]); await app.key("Escape"); await until("the picker to close", async () => !(await pickerOpen())); assert.ok(await app.run("!!document.querySelector('dialog[open]')"), "Escape closed the dialog as well");
      await choose("Claude Code", "Small 4", FIELD); await picker(true, FIELD); assert.equal(await app.run(`!!document.querySelector("${PICKER} button[aria-pressed]")`), false); await picker(false); await choose("Codex", "Wide 7", FIELD); await picker(true, FIELD); await effort(0); await fast(); await sleep(300); assert.equal(await model(FIELD), "Model: Wide 7, Low, Fast"); await app.shot("74-runs-on-effort"); await picker(false);
      await app.type(NAME, "Rue", { replace: true }); await app.click("Create"); await opened("Rue"); assert.deepEqual(await choice("Rue"), { agent: "codex", model: "stand-in-wide", effort: "low", fast: true, approval: (await mate("Rue")).approval }); await ends("Rue", "Good morning"); assert.deepEqual(runs("codex").at(-1).on, { model: "stand-in-wide", effort: "low", serviceTier: "priority" });
      await app.click("New mate"); await ready(); assert.match(await model(FIELD), /^Model: Wide 7/); assert.doesNotMatch(await model(FIELD), /Fast/); await app.key("Escape"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
    });
    await check("Runs on: a new mate on a Mates model is made in the cloud, with its effort", async () => {
      await app.click("New mate"); await pick("Scheduler"); await choose("Mates", "Auto-mate", FIELD); await picker(true, FIELD); const thinks = await app.run(`!!document.querySelector("${PICKER} [role=slider]")`); if (thinks) await effort(1); await picker(false); await app.type(NAME, "Nia", { replace: true }); await app.click("Create"); await opened("Nia"); assert.equal((await mate("Nia")).home, "cloud");
      const made = await cloud(`return s.called("mates/index:create").at(-1)`); console.log(`      sent ${JSON.stringify({ ...made, instructions: undefined })}`); assert.equal(made.name, "Nia"); assert.equal(made.model, "casuro/auto"); if (thinks) assert.ok(made.thinkingLevel, "the effort was not sent");
    });
    await check("Runs on: Edit changes nothing until Save, then the model, effort and Fast of that mate", async () => {
      await atHand("Rue"); const was = await choice("Rue"); await more("Edit"); await until("the dialog", () => app.run(`!!document.querySelector("${FIELD}")`)); assert.equal(await model(FIELD), "Model: Wide 7, Low, Fast"); await choose("Claude Code", "Big 5", FIELD); await picker(true, FIELD); await effort(3); await fast(); await sleep(300); assert.equal(await model(FIELD), "Model: Big 5, Extra high, Fast"); await app.shot("75-edit"); await picker(false); assert.deepEqual(await choice("Rue"), was);
      await app.click("Save"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')")); assert.deepEqual(await choice("Rue"), { ...was, agent: "claude", model: "big", effort: "xhigh", fast: true }); assert.equal(await model(), "Model: Big 5, Extra high, Fast"); await ends("Rue", "Still there?"); const { argv, prompt } = runs("claude").at(-1); assert.deepEqual([flag(argv, "--effort"), flag(argv, "--settings")], ["xhigh", '{"fastMode":true}']); assert.match(prompt, /Good morning/);
      await more("Edit"); await until("the dialog", () => app.run(`!!document.querySelector("${FIELD}")`)); await choose("Claude Code", "Small 4", FIELD); await app.click("Save"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')")); assert.deepEqual([(await choice("Rue")).effort, (await choice("Rue")).fast], [undefined, undefined]);
    });
    await check("Host: This Mac and Mates Cloud offer only their own models, in the dialogs and in the prompt box, and Edit changes it", async () => {
      const { mac } = await app.state(), rail = async (at) => { await picker(true, at); const all = await providers(); await picker(false); return all; };
      await app.click("New mate"); await pick("Follow-up"); assert.equal(await host(), "Dynamic"); await choose("Claude Code", "Small 4", FIELD); assert.deepEqual(await rail(FIELD), ["Mates", "Claude Code", "Codex"]);
      await runAt("Mates Cloud"); assert.match(await model(FIELD), /^Model: Auto-mate/); assert.deepEqual(await rail(FIELD), ["Mates"]); await runAt(mac); assert.match(await model(FIELD), /^Model: Small 4/); assert.deepEqual(await rail(FIELD), ["Claude Code", "Codex"]); await app.shot("76-host");
      await app.type(NAME, "Hal", { replace: true }); await app.click("Create"); await opened("Hal"); let m = await mate("Hal"); assert.deepEqual([m.host, m.home, m.sides, m.model], ["mac", "mac", ["mac"], "small"]); assert.deepEqual(await rail(), ["Claude Code", "Codex"]);
      await more("Edit"); await until("the dialog", () => app.run(`!!document.querySelector("${HOST}")`)); assert.equal(await host(), mac); await runAt("Mates Cloud"); await app.click("Save"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')")); await until("its new host", async () => (await mate("Hal")).host === "cloud"); m = await mate("Hal"); assert.equal(m.home, "cloud"); assert.match(await model(), /^Model: Auto-mate/); assert.deepEqual(await rail(), ["Mates"]); await app.shot("77-host-cloud");
      await app.run(`window.api.remove(${JSON.stringify(m.id)})`); await until("it to go", async () => !(await mate("Hal")));
    });
    await check("a cloud mate has the same picker, and no approval modes", async () => {
      const were = await cloud(`return s.db["mates/index:modelOptions"]`); await cloud(`s.set("mates/index:modelOptions", [...s.db["mates/index:modelOptions"], { id: "a/one", label: "One", provider: "a" }])`); await app.click("Mia"); await opened("Mia"); assert.equal(await modeButton(), undefined);
      await until("the new model", async () => (await app.state()).cloud.models.some((m) => m.id === "a/one")); await picker(); assert.deepEqual(await providers(), ["Mates", "Claude Code", "Codex"]); assert.deepEqual((await offered()).slice(0, 2), ["Auto-mate", "One"]); await app.type(`${PICKER} input`, "One"); assert.deepEqual(await offered(), ["One"]); await app.shot("59-cloud-picker"); await app.key("Enter"); await until("the model", async () => (await model()).startsWith("Model: One"));
      await picker(); await effort(0); await until("the effort on the server", () => cloud(`return s.called("mates/index:update").some((c) => c.thinkingLevel)`)); await picker(false); assert.deepEqual(await cloud(`return s.called("mates/index:update").find((c) => c.mateId === "m1")`), { mateId: "m1", model: "a/one" });
      await cloud(`s.set("mates/index:modelOptions", ${JSON.stringify(were)})`); await app.run(`window.api.update("m1", { model: "casuro/auto" })`); await app.click("Follow-up"); await opened("Follow-up");
    });
    await check("a reply to a cloud mate goes with the words it answers", async () => {
      const sends = `s.chat.of("m1").sends`, sent = async (n) => { await until("the server to have it", async () => (await cloud(`return ${sends}.length`)) === n); return cloud(`return ${sends}.at(-1)`); }, answers = (text) => cloud(`const sub = ${sends}.at(-1).submissionId; s.chat.answer("m1", sub, ${JSON.stringify(text)}); s.chat.end("m1", sub)`), had = await cloud(`return ${sends}.length`);
      await app.click("Mia"); await opened("Mia"); await say("Any news from Dana?"); await sent(had + 1); await answers("Dana said **yes** this morning."); await app.sees("Dana said yes this morning."); await idle("Mia"); const to = (await chat("Mia")).filter((i) => i.kind === "mate").at(-1);
      await reply(to); await until("the reply bar", bar); assert.match(await bar(), /^Replying to Mia Dana said/); await say("What time?"); assert.equal((await sent(had + 2)).body, "> From your message:\n> Dana said **yes** this morning.\n\nWhat time?"); assert.equal(await bar(), null); await answers("At ten."); await app.sees("At ten."); await idle("Mia");
      const mine = (await chat("Mia")).filter((i) => i.kind === "user").at(-1); assert.deepEqual([mine.text, mine.reply.id], ["What time?", to.id]); await app.shot("60-cloud-reply"); await app.click("Follow-up"); await opened("Follow-up");
    });
    await check("an answered message further back is read in before it is shown", async () => {
      await cloud(`for (let i = 1; i <= 160; i++) { s.chat.user("m2", "Question " + i, "b" + i); s.chat.answer("m2", "b" + i, "Answer " + i); s.chat.end("m2", "b" + i); } s.chat.user("m2", "> From your message:\n> Answer 3\n\nStill so?", "b161"); s.chat.answer("m2", "b161", "Still so."); s.chat.end("m2", "b161"); s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "m2" ? { ...m, lastMessageAt: Date.now() } : m)))`.replace(/\n/g, "\\n"));
      await app.click("Max"); await opened("Max"); await app.sees("Still so."); assert.ok(!(await chat("Max")).some((i) => i.text === "Answer 3"));
      const had = (await chat("Max")).length, mine = (await chat("Max")).filter((i) => i.kind === "user").at(-1), quote = `[data-item="${mine.id}"] button`; assert.equal(mine.text, "Still so?"); assert.equal(mine.reply.text, "Answer 3"); await app.shot("67-answered-further-back");
      const id = (await chat("Max")).find((i) => i.text === "Answer 160").id.replace("b160", "b3"); assert.equal(mine.reply.id, ""); await app.clickOn(`${quote}[title="Show the message"]`); // where it is, is not known until it is read
      await until("the message to be read in and shown", async () => (await app.run(`!!document.querySelector('[data-item="${id}"]')`)) && (await inView({ id })), 20000); assert.ok((await chat("Max")).length > had); await sleep(600); assert.ok(await inView({ id })); await app.shot("68-read-in");
      await toEnd({ id }); await app.clickOn(`${quote}[title="Show the message"]`); await until("the message to come into view", () => inView({ id })); await app.click("Follow-up"); await opened("Follow-up");
    });
  },
  async cloud() {
    await check("* two mates with a past: words, a note, two routines and a live page", async () => {
      await make("Scheduler", "Scheduler"); await app.run(`window.api.update(${JSON.stringify((await mate("Scheduler")).id)}, { agent: "codex" })`); await say("Good morning"); await sleep(300); await idle("Scheduler");
      await app.click("Follow-up"); await opened("Follow-up"); await say("Every weekday at 9"); await need(); await app.click("Yes, go ahead"); await idle("Follow-up"); const id = (await mate("Follow-up")).id; await app.run(`window.api.saveNotes("${id}", "Never write on Fridays.")`);
      await panel("Routines"); await app.click("Add a routine"); await app.type("form[aria-label='Add a routine'] input", "By hand"); await app.type("form[aria-label='Add a routine'] textarea", "Look at the invoices."); await app.click("Save"); await app.click("Run By hand now"); await app.sees("Routine done: By hand."); await idle("Follow-up");
      await panel("Computer"); await say(`Write to Dana at ${site.url}/mail`); await need(); await app.click("No"); await idle("Follow-up");
    });
    let before; // the tabs, as they were before anybody signed in
    await check("signed out, this Mac's mates work and nothing of the cloud is in the way", async () => {
      await app.click("Scheduler"); await app.click("Follow-up"); await panel("Computer"); await inPanel("127.0.0.1"); before = await tabs(); assert.ok(before.length >= 2, JSON.stringify(before));
      const s = await app.state(); assert.equal(s.cloud.link, "signed-out"); assert.equal(s.cloud.account, null); assert.deepEqual(s.apps, []); assert.deepEqual(await names("cloud"), []); assert.ok(!(await app.text()).includes("This Mac"), "a place is still named"); await app.shot("24-signed-out");
    });
    const saved = () => JSON.parse(fs.readFileSync(path.join(app.data, "settings.json"), "utf8"));
    const toWingmate = (what) => fs.readFileSync(path.join(app.data, "wingmate", "data", "told.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.do === what);
    const wingmateOn = (on) => until(on ? "Wingmate to listen" : "Wingmate to stop", async () => { const s = await app.run("window.api.mac.state()"); return on ? s.phase === "listening" : !s.on; });
    /** One press on its row, what the program was then told to ask, and another press. */
    const asksAt = async () => { await app.clickOn("nav button[aria-pressed]"); await wingmateOn(true); const said = toWingmate("setup").at(-1); await app.clickOn("nav [aria-label='Stop Wingmate']"); await wingmateOn(false); return said; };
    await check("Wingmate works signed out on a plan of this Mac, and Settings picks its model", async () => {
      await until("the row", () => app.run("!!document.querySelector('nav button[aria-pressed]')")); assert.match((await asksAt()).baseUrl, /^http:\/\/127\.0\.0\.1:/); assert.equal(saved().wingmate, undefined, "it was kept without being picked");
      await settings(); await page("Wingmate"); assert.equal(await model(), "Model: Big 5"); await picker(); assert.deepEqual(await providers(), ["Claude Code", "Codex"]); assert.ok(!(await app.run(`!!document.querySelector("${PICKER} [role=slider]")`)), "it asks how hard to think"); await picker(false);
      await choose("Codex", "Wide 7"); const { on, model: id } = saved().wingmate; assert.equal(on, "codex"); await settings(false);
      assert.match((await asksAt()).baseUrl, /^http:\/\/127\.0\.0\.1:/); assert.equal(toWingmate("start").length, 2, "the program for the old model was kept"); assert.ok(id); assert.ok(!(await cloud(`return s.called("mates/mac:open").length`)), "Mates was asked");
    });
    await check("signing in goes through the browser, and the cloud's mates join the same list beside open tabs", async () => {
      await signIn(); await app.sees("Finish in your browser"); await app.shot("25-signing-in"); await cameBack(); await signedIn();
      assert.deepEqual(await names("mac"), ["Follow-up", "Scheduler"]); assert.deepEqual(await names("cloud"), ["Mia", "Max"]); assert.deepEqual(await tabs(), before); await inPanel("127.0.0.1");
      for (const name of ["Follow-up", "Scheduler", "Mia", "Max"]) assert.ok(await app.run(`document.querySelector("section[aria-label=Mates]").innerText.includes(${JSON.stringify(name)})`), name);
      await app.click("Mia"); await opened("Mia"); assert.equal((await tabs()).length, before.length + 1); assert.ok(!(await app.native()).some((v) => v.visible), "the other mate's live page is in front of a cloud mate"); await app.shot("26-both-homes");
    });
    await check("Wingmate on Mates Cloud, picked in Settings, from the next press on", async () => {
      await settings(); await page("Wingmate"); await picker(); assert.deepEqual(await providers(), ["Mates", "Claude Code", "Codex"]); await provider("Mates"); assert.deepEqual(await offered(), ["GPT-6.1 Terra", "Claude Haiku 5.5"]); await picker(false);
      for (const dark of [false, true]) { await app.dark(dark); await sleep(250); await app.shot(`settings-page-${dark ? "dark" : "light"}`); await picker(); await provider("Mates"); await sleep(250); await app.shot(`settings-picker-${dark ? "dark" : "light"}`); await picker(false); }
      await app.dark(false); await choose("Mates", "Claude Haiku 5.5"); assert.deepEqual(saved().wingmate, { on: "casuro", model: "anthropic/claude-haiku-5.5" }); await settings(false);
      const said = await asksAt(), pilot = () => toWingmate("talk").at(-1).autopilot; assert.equal(said.baseUrl, "https://casuro.test/api/mac-ai/v1"); assert.equal(said.token, "anthropic/claude-haiku-5.5");
      const SWITCH = "main [role=switch][aria-label=Autopilot]", switched = async (to) => { await settings(); await page("Wingmate"); await app.clickOn(SWITCH); await until("the switch", () => app.run(`document.querySelector("${SWITCH}").ariaChecked === "${to}"`)); await until("it to be kept", () => saved().wingmate.autopilot === to); await settings(false); await asksAt(); };
      assert.equal(pilot(), true); const starts = toWingmate("start").length; await switched(false); assert.equal(pilot(), false); assert.equal(saved().wingmate.model, "anthropic/claude-haiku-5.5"); await switched(true); assert.equal(pilot(), true); assert.equal(toWingmate("start").length, starts, "it was started again for the switch");
    });
    await check("Wingmate opens its bar, asks what it needs, works, asks, answers and stops, from the row and the keys", async () => {
      const at = path.join(app.data, "wingmate", "data"); const ends = toWingmate("quit").length;
      await app.run(`window.api.mac.choose("casuro")`); await until("the program for the last model to end", () => toWingmate("quit").length > ends); await sleep(300); fs.rmSync(path.join(at, "told.jsonl"));
      const plays = (list) => fs.writeFileSync(path.join(at, "plays.json"), JSON.stringify(list)), ROW = "nav button[aria-pressed]", STOP = "nav [aria-label='Stop Wingmate']", on = () => app.run(`document.querySelector("${ROW}").ariaPressed === "true"`);
      const inBar = (js) => app.inMain(`const w = electron.BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Wingmate"); return w ? w.webContents.executeJavaScript(${JSON.stringify(js)}) : null`);
      const press = (name) => inBar(`[...document.querySelectorAll("button")].find((b) => (b.ariaLabel || b.innerText) === "${name}").click()`), gone = () => until("the bar to close", async () => !(await inBar("1")) && !(await on()));
      const says = async (text) => {
        await until(`the bar to say "${text}"`, async () => (await inBar("document.querySelector('[role=status]')?.innerText"))?.includes(text));
        await until("its shape to hang in the middle of the upper edge, with every button on it", () => inBar(`(() => { const r = document.querySelector("[role=group]").getBoundingClientRect(); return innerWidth === 400 && innerHeight === 240 && r.top === 0 && r.left >= 0 && r.bottom <= innerHeight && Math.abs(r.left + r.right - innerWidth) < 1 && [...document.querySelectorAll("button")].every((b) => { const q = b.getBoundingClientRect(); return q.left >= r.left && q.right <= r.right && q.bottom <= r.bottom; }); })()`), 3000);
      };
      fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, "allowed.json"), JSON.stringify({ screen: false }));
      const HEARD = "Find the cheapest train to Lyon on Friday and put it in my calendar", ASKS = "Buy the 08:12 train to Lyon for 39 euros with the card kept in the shop?", ENDS = "The 08:12 on Friday is the cheapest, at 39 euros. It is in your calendar.";
      plays([[1500, { is: "level", level: 0 }, 1000, ...Array.from({ length: 20 }, () => [{ is: "level", level: 0.8 }, 50]).flat(), 1500, { is: "heard", text: HEARD, final: false }, 2000, { is: "heard", text: HEARD, final: true }, { is: "step", text: "Opening the timetable in Safari" }, 2000, { is: "ask", ask: "a1", text: ASKS }, { is: "step", text: "Paying" }, 100, { is: "done", ok: true, stopped: false, asks: true, text: ENDS }], [2500, { is: "heard", text: "Thank you", final: true }, { is: "step", text: "Closing Safari" }, 1500, { is: "heard", text: "wait, keep it open", final: false }, ...Array.from({ length: 24 }, () => [{ is: "level", level: 0.8 }, 50]).flat(), { is: "heard", text: "wait, keep it open", final: true }, 2500, { is: "done", ok: true, stopped: false, text: "Gladly." }],
        [1500, { is: "heard", text: "Now play", final: false }, 1000, { is: "heard", text: "Now play some music", final: true }, { is: "done", ok: false, stopped: false, text: "Music is not on this Mac." }], [3000, { is: "heard", text: "Open Notes", final: true }, 60_000]]);
      const place = () => app.run(`(() => { const r = document.querySelector("${ROW}"), at = (e) => { const { x, y, height } = e.getBoundingClientRect(); return [x, y, height]; }; return [at(r), at(r.querySelector("svg")), at(r.querySelector("span"))].flat().map((n) => Math.round(n * 10) / 10); })()`);
      await sleep(1000); const idle = await place();
      assert.equal(await app.run(`!!document.querySelector("${STOP}")`), false, "it can be stopped before it is live");
      await app.clickOn(ROW); await says("Let Mates see your screen"); assert.ok(await on()); assert.equal(await app.run(`document.querySelector("${ROW}").innerText.replace(/\\s+/g, " ").trim()`), "Wingmate Live"); await until("the row where it was, once its icon has moved for the pointer", async () => JSON.stringify(await place()) === JSON.stringify(idle), 3000);
      await app.clickOn(ROW); await sleep(300); assert.ok(await on(), "a click on the row stopped it"); assert.equal(toWingmate("stop").length, 0);
      for (const dark of [false, true]) { await app.dark(dark); await sleep(250); await app.shot(`sidebar-row-on-${dark ? "dark" : "light"}`); }
      await press("Allow"); await says("Listening");
      const wave = () => inBar("[...document.querySelectorAll('[data-wave] > *')].map((b) => Math.round(b.getBoundingClientRect().height))"), seen = () => inBar("getComputedStyle(document.querySelector('[data-wave]')).opacity"), flat = (w) => w?.length === 4 && w.every((h) => h === 3);
      assert.equal(await seen(), "0", "the wave is there before it hears"); await until("the wave, with the first level", async () => (await seen()) === "1"); assert.ok(flat(await wave()), "it moves in silence"); await sleep(300); assert.ok(flat(await wave()), "it moves by itself");
      await until("the wave to be as high as the sound", async () => (await wave()).every((h) => h >= 11)); await until("the wave to be flat again", async () => flat(await wave())); await says("put it in my calendar"); await says("Opening the timetable"); await says(ASKS);
      await press("Yes"); await says("Listening"); await says("Closing Safari"); assert.equal(await inBar("!!document.querySelector('[data-wave]')"), false); const high = () => inBar("document.querySelector('[role=group]').offsetHeight"), before = (await sleep(600), await high()); await says("wait, keep it open"); await until("the wave while it works", async () => (await wave()).some((h) => h >= 11)); assert.equal(await high(), before, "the bar grew for the words"); await says("Closing Safari"); await says("Done"); await says("Listening"); assert.ok(!(await inBar("document.body.innerText")).includes("08:12"), "the bar shows the answer"); assert.deepEqual(toWingmate("answer").map((l) => l.yes), [true]);
      await until("the wave, with words and no level", async () => (await seen()) === "1"); await says("Music is not on this Mac."); await says("Open Notes"); await press("Stop"); await gone(); assert.equal(toWingmate("stop").length, 1); assert.deepEqual(toWingmate("talk").at(-1).names.slice(0, 3), ["Casuro", "Wingmate", "Mates"]); assert.ok(toWingmate("talk").at(-1).names.includes("Mia"), "a mate's name is not there");
      for (const dark of [false, true]) { await app.dark(dark); await app.shot(`sidebar-row-${dark ? "dark" : "light"}`); }
      const keys = () => app.inMain("[...global.e2eShortcuts.values()][0](); return true");
      await keys(); await says("Listening"); await keys(); await gone(); assert.equal(toWingmate("start").length, 1); await app.dark(false);
      // Another app has the keys: the row does not show them.
      const row = () => app.run(`document.querySelector("${ROW}").innerText.trim()`), press2 = async () => { await app.clickOn(ROW); await until("the bar", on); await app.clickOn(STOP); await gone(); assert.equal(await app.run(`!!document.querySelector("${STOP}")`), false); };
      await until("the row to show the keys", async () => /Space/.test(await row())); await app.inMain("global.e2eTaken = true; global.e2eShortcuts.clear(); return true"); await press2(); await until("the row without the keys", async () => (await row()) === "Wingmate");
      await app.inMain("global.e2eTaken = false; return true"); await press2(); await until("the row to show the keys", async () => /Space/.test(await row()));
    });
    await check("Wingmate teaches a lesson written on its page: a step is seen to be done, Next moves on, and it ends", async () => {
      const at = path.join(app.data, "wingmate", "data"), bar = (js) => app.inMain(`const w = electron.BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Wingmate"); return w ? w.webContents.executeJavaScript(${JSON.stringify(js)}) : null`);
      const says = (text) => until(`the bar to say "${text}"`, async () => (await bar("document.querySelector('[role=group]')?.innerText"))?.includes(text)), press = (name) => bar(`[...document.querySelectorAll("button")].find((b) => b.innerText === "${name}").click()`);
      fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, "allowed.json"), "{}"); fs.rmSync(path.join(at, "told.jsonl"), { force: true });
      fs.writeFileSync(path.join(at, "plays.json"), JSON.stringify([[600, { is: "done", ok: true, why: "begin", text: "" }], [1500, { is: "looking" }, 400, { is: "done", ok: true, why: "acted", lesson: "next", text: "" }], [{ is: "done", ok: true, why: "begin", text: "" }]]));
      await app.sees("Make a checklist in Notes"); await add("New lesson"); await until("the editor", () => app.run(`!!document.querySelector(".lesson-text li")`));
      await app.type("input[aria-label=Title]", "Send a mail"); await app.key("Enter"); await app.key("Enter"); await app.type(".lesson-text", "Open Mail"); await app.key("Enter"); await app.type(".lesson-text", "Press New Message"); await app.key("Enter"); await app.shot("lesson-editor"); await app.click("Save");
      await until("it to be kept", () => fs.existsSync(path.join(app.data, "wingmate", "lessons", "send-a-mail.md"))); assert.equal(fs.readFileSync(path.join(app.data, "wingmate", "lessons", "send-a-mail.md"), "utf8"), "---\ntype: lesson\ntitle: Send a mail\n---\n\n1. Open Mail\n2. Press New Message\n"); await app.shot("lessons");
      await app.click("Start"); await says("Step 1 of 2"); await says("Open Mail"); assert.equal(await bar("[...document.querySelectorAll('button')].find((b) => b.innerText === 'Back').disabled"), true); await says("Step 2 of 2"); await says("Press New Message");
      await until("it to wait", () => toWingmate("talk").length === 4); assert.deepEqual(toWingmate("talk").map((l) => [l.autopilot, l.teach.at, l.teach.why]), [[false, 0, "begin"], [false, 0, "wait"], [false, 1, "begin"], [false, 1, "wait"]]);
      await press("Next"); await says("Lesson finished"); await until("the bar to close", async () => !(await bar("1"))); await app.click("Close Send a mail");
    });
    await check("a lesson is shared by a link, one of somebody else is looked at before it is added, and those of the account are here", async () => {
      const at = path.join(app.data, "wingmate"), kept = (id) => path.join(at, "lessons", `${id}.md`), arrive = (rest) => app.inMain(`electron.app.emit("open-url", { preventDefault() {} }, "ai.casuro.app://${rest}")`), link = (url) => arrive(`lesson?link=${encodeURIComponent(url)}`);
      const front = (name) => until(`the tab ${name}`, () => app.run(`document.querySelector("main [role=tab][aria-selected=true]")?.innerText.trim() === ${JSON.stringify(name)}`)), noDialog = () => until("the dialog to close", () => app.run(`!document.querySelector("dialog[open]")`));
      if ((await app.state()).cloud.link !== "ready") { await signIn(); await cameBack(); }
      await until("the lesson to be in the account", () => cloud(`return [...s.lessons.values()].some((l) => l.title === "Send a mail")`)); assert.equal(await cloud("return s.lessons.size"), 1, "the sample went along");
      await app.click("Send a mail"); await front("Send a mail"); await app.shot("lesson-share"); await app.click("Share"); await app.sees("Link copied");
      const mine = await app.inMain("return global.e2eCopied"); assert.match(mine, /^https:\/\/app\.test\/lesson\/[\w-]{43}$/);
      await link(mine); await until("the lesson behind the link", () => app.run(`document.querySelector("dialog[open]")?.innerText.includes("Press New Message")`)); await app.click("Add to Library"); await noDialog(); assert.equal(fs.existsSync(kept("send-a-mail-2")), false, "one's own is there twice");
      // Somebody else's, typed in. Nothing is kept of it before a button is pressed.
      const token = "m".repeat(43), picture = kept("put-a-picture-in-an-email"); await cloud(`s.othersLessons.push({ token: "${token}", title: "Put a picture in an email", description: "For the weekly offer.", body: "1. Open Mail\\n2. Press New Message\\n3. Drag the picture into the message" }); return 1`);
      await add("Add from link"); await app.type("dialog[open] input", `https://evil.test/lesson/${token}`); await app.key("Enter"); await app.sees("on a server that this app is not connected to");
      await app.type("dialog[open] input", `https://app.test/lesson/${token}`, { replace: true }); await app.key("Enter"); await app.sees("Drag the picture into the message"); await app.shot("lesson-add");
      await link(mine); await sleep(400); assert.ok(await app.run(`document.querySelector("dialog[open]").innerText.includes("Drag the picture into the message")`), "another link changed the open dialog");
      await app.key("Escape"); await noDialog(); assert.equal(fs.existsSync(picture), false, "looked at, and it was added");
      fs.writeFileSync(path.join(at, "data", "plays.json"), JSON.stringify([[600, { is: "done", ok: true, why: "begin", text: "" }]])); const turns = toWingmate("talk").length;
      await link(`https://app.test/lesson/${token}`); await app.sees("Drag the picture into the message"); await app.click("Start"); await until("the lesson to be taught", () => toWingmate("talk").length > turns); assert.equal(toWingmate("talk").at(-1).teach.title, "Put a picture in an email");
      await app.clickOn("nav [aria-label='Stop Wingmate']"); await front("Put a picture in an email"); assert.ok(fs.existsSync(picture));
      // Written in the web app, and opened from there.
      await cloud(`s.saveLesson({ key: "from-the-web", title: "Close the till", body: "1. Open Numbers" }); return 1`); await app.sees("Close the till"); await arrive("lesson?key=from-the-web"); await front("Close the till");
      // What the document would lose opens as the file, until nothing of it would be lost.
      const more = () => app.clickOn("form[aria-label=Lesson] button[aria-label=More]"), file = () => app.run(`document.querySelector("textarea[aria-label=Markdown]")?.value ?? null`);
      for (const [n, lost] of ["Press <kbd>Cmd</kbd>", "Go <!-- mine -->", "Look\n\n| Key | Does |\n|---|---|\n| A | B |"].entries()) {
        const title = `Lossy ${n}`; await cloud(`s.saveLesson(${JSON.stringify({ key: `lossy-lesson-${n}`, title, body: `1. ${lost}` })}); return 1`); await app.sees(title); await app.click(title); await front(title); await until("the file", async () => (await file())?.includes(lost));
        await more(); await app.sees("Delete"); assert.ok(!(await app.text()).includes("Edit as document"), lost); await app.key("Escape"); if (n === 2) await app.shot("lesson-lossy");
      }
      await app.type("textarea[aria-label=Markdown]", "---\ntitle: Lossy 2\n---\n\n1. Look", { replace: true }); await more(); await app.click("Edit as document"); await until("the document", () => app.run(`document.querySelector("[aria-label=Lesson][role=textbox]")?.innerText.trim() === "Look"`));
      await app.run(`document.querySelector("[aria-label=Lesson][role=textbox]").focus()`); await app.key("End"); await app.type("[aria-label=Lesson][role=textbox] p", " & 1 < 2");
      await app.key("s", 4); await until("it to be saved", () => /\n1\. .*&.*\n$/.test(fs.readFileSync(kept("lossy-2"), "utf8"))); assert.ok(!/&(?:amp|lt);/.test(fs.readFileSync(kept("lossy-2"), "utf8")), "signs were written as names"); for (const n of [0, 1, 2]) await app.click(`Close Lossy ${n}`);
      await app.click("Send a mail"); await front("Send a mail"); await app.clickOn("form[aria-label=Lesson] button[aria-label=More]"); await app.click("Stop sharing"); await app.sees("Stop sharing Send a mail?"); await app.shot("lesson-stop-sharing"); await app.click("Stop sharing"); await noDialog();
      await link(mine); await app.sees("This lesson is no longer shared."); await app.shot("lesson-gone"); await app.clickOn("dialog[open] button[data-focus]"); await noDialog();
      await arrive("callback?state=old"); await sleep(300); assert.ok(!(await app.text()).includes("newer version")); await arrive("something/new"); await app.sees("This link needs a newer version of Mates."); await app.click("Dismiss");
      for (const name of ["Close the till", "Put a picture in an email", "Send a mail"]) await app.click(`Close ${name}`);
    });
    await check("a mate is shared by a link: the file is looked at, changed, sent out and taken back", async () => {
      if ((await app.state()).cloud.link !== "ready") { await signIn(); await cameBack(); }
      const share = async (name) => { await app.clickOn(`nav button[aria-label="More for ${name}"], button[aria-label="More for ${name}"]`); await app.click("Share"); }, row = (title) => app.run(`[...document.querySelectorAll("dialog[open] li button")].find((b) => b.innerText.startsWith("${title}")).click()`);
      await share("Mia"); await app.sees("What it knows"); await app.shot("mate-share"); await row("Job"); await app.sees("Description");
      await app.type("dialog[open] textarea[id$=job]", "Helps students.", { replace: true }); await app.clickOn("dialog[open] button[aria-label=Back]"); await app.click("Copy link"); await app.sees("Link copied");
      assert.match(await app.inMain("return global.e2eCopied"), /^https:\/\/app\.test\/mate\/[\w-]{43}$/); assert.match(await cloud(`return s.mateLinks.get("m1").shared.text`), /Helps students/);
      await app.clickOn("dialog[open] button[aria-label=More]"); await app.click("Stop sharing"); await app.sees("Stop sharing Mia?"); await app.clickOn("dialog[open] dialog[open] button.bg-destructive, dialog[open] dialog[open] div:last-child > button:last-child"); await until("it to be taken back", () => cloud(`return !s.mateLinks.get("m1").shared`));
      await app.key("Escape"); await until("the dialog to close", () => app.run(`!document.querySelector("dialog[open]")`));
    });
    await check("a mate of each home at work at once, side by side", async () => {
      await app.click("Follow-up"); await opened("Follow-up"); await say("Slow 4 beside"); await app.click("Open Mia beside"); await opened("Mia"); await app.type("textarea[aria-label='Message Mia']", "Any news from Dana?"); await app.key("Enter");
      await until("the server to have it", () => cloud(`return s.chat.of("m1").sends.length`)); assert.equal(await cloud(`return s.chat.of("m1").sends[0].body`), "Any news from Dana?"); await app.shot("27-side-by-side");
      await cloud(`const sub = s.chat.of("m1").sends[0].submissionId; s.chat.answer("m1", sub, "Dana said **yes** this morning."); s.chat.end("m1", sub)`);
      await app.sees("Dana said yes this morning."); await idle("Mia"); await idle("Follow-up"); await app.sees("Done: Slow 4 beside"); assert.ok(!(await chat("Mia")).some((i) => /Slow 4/.test(i.text)));
      await app.clickOn("main [aria-label='Close Mia']"); await until("one pane", async () => !(await tabs()).some(([t]) => t === "Mia")); // and the side panel has its room again
    });
    await check("a mate of the cloud works in its browser on this Mac, asks once, and its panel shows it", async () => {
      await app.click("Mia"); await opened("Mia"); const before = await cloud(`return s.chat.of("m1").sends.length`);
      await app.type("textarea[aria-label='Message Mia']", `Write to Dana at ${site.url}/mail`); await app.key("Enter"); await until("the server to have it", async () => (await cloud(`return s.chat.of("m1").sends.length`)) > before);
      const step = async (op, args) => { const id = await cloud(`return s.step(s.chat.of("m1").sends.at(-1).mac.id, "m1", ${JSON.stringify(op)}, ${JSON.stringify(args)}).id`); return { get: () => cloud(`return s.steps.find((c) => c.id === "${id}")`) }; };
      const done = async (c) => until("the answer", async () => { const x = await c.get(); return x.status === "done" && x; }), does = async (op, args) => done(await step(op, args)), ref = (text, name) => new RegExp(`\\[(e\\d+)\\] [^\\n"]*"${name}`).exec(text)[1];
      const open = await does("open", { url: `${site.url}/mail` }); assert.ok(open.ok, open.result); await inPanel("/mail"); await app.shot("27b-cloud-mate-here");
      const typed = await does("type", { ref: ref(open.result, "To"), text: "dana@example.com" }); assert.ok(typed.ok, typed.result); site.got.length = 0;
      const send = await step("click", { ref: ref(typed.result, "Send") }); await need(); assert.equal((await app.state()).needs.length, 1); assert.equal((await send.get()).status, "taken"); assert.equal(site.got.length, 0);
      await app.click("Yes, send"); assert.ok((await done(send)).ok); await until("the mail", () => site.got.length); assert.equal(site.got[0].body.to, "dana@example.com"); assert.equal((await app.state()).needs.length, 0);
      await cloud(`const sub = s.chat.of("m1").sends.at(-1).submissionId; s.chat.answer("m1", sub, "Sent."); s.chat.end("m1", sub)`); await idle("Mia"); await app.click("Follow-up");
    });
    await check("every plan stands side by side, whichever mate is open", async () => {
      await until("the cloud's plan", async () => /Mates Cloud\d/.test(await strip())); const all = await strip(); assert.match(all, /^Claude34% ChatGPT56% Mates Cloud\d+%$/); for (const name of ["Mia", "Follow-up"]) { await app.click(name); await opened(name); assert.equal(await strip(), all); }
      await app.size(860, 700); await sleep(500); assert.ok(await app.run("(() => { const r = document.querySelector('footer button[aria-haspopup=dialog]').getBoundingClientRect(); return r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()"), "the strip does not fit"); await app.shot("38-usage-narrow"); await app.size(1280, 840);
    });
    await check("what waits from both homes is answered in Activity, each to its own", async () => {
      await cloud(`s.set("mates/approvals:pendingForOwner", [{ approvalId: "a1", mateId: "m1", mateName: "Mia", requesterName: "Bo", scope: "google-calendar", level: "summary", detail: "Tuesday's meetings", channelName: "sales", createdAt: Date.now() }])`);
      await app.click("Follow-up"); await say("Which colour?"); await until("both cards", async () => (await app.state()).needs.length === 2); assert.equal(await app.inMain("return electron.app.dock.getBadge()"), "2");
      await app.click("Activity"); await sleep(700); await app.shot("28-activity-waits"); await answer("Mia", "No"); await until("the answer", () => cloud(`return s.called("mates/approvals:decide").length`));
      assert.deepEqual(await cloud(`return s.called("mates/approvals:decide")`), [{ approvalId: "a1", decision: "denied" }]); await until("one card less", async () => (await app.state()).needs.length === 1);
      await answer("Follow-up", "White"); await idle("Follow-up"); await until("no card left", async () => !(await app.state()).needs.length); assert.match(await last("Follow-up"), /answered: White/);
    });
    await check("Activity says what was done, newest first, and a row opens its chat", async () => {
      const { rows } = await app.run("window.api.activity.get()"), id = (await mate("Follow-up")).id; assert.ok(rows.length); assert.deepEqual(rows.map((r) => r.at), rows.map((r) => r.at).sort((a, b) => b - a)); assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
      assert.ok(rows.some((r) => r.mateId === id && r.kind === "done")); assert.ok(rows.some((r) => r.mateId === id && r.kind === "routine" && /By hand|Morning check/.test(r.title)), JSON.stringify(rows.map((r) => [r.kind, r.title])));
      await app.click("Activity"); await app.sees("Which colour?"); await app.shot("29-activity"); await app.run(`[...document.querySelectorAll("main button")].find((b) => b.innerText.includes("Which colour?")).click()`); await opened("Follow-up");
    });
    await check("Mates and the Library fold, say that something waits, and stay folded over a restart", async () => {
      const shown = (name) => app.run(`(() => { const e = [...document.querySelectorAll("section[aria-label=Mates] li button")].find((b) => b.innerText.startsWith(${JSON.stringify(name)})); return !!e && getComputedStyle(e).visibility === "visible" && !e.closest("[inert]"); })()`);
      assert.equal(await folded("Mates"), false); assert.ok(await shown("Mia")); await fold("Mates"); await until("Mates to fold", () => folded("Mates")); await sleep(300); assert.ok(!(await shown("Mia")));
      const dot = () => app.run("!!document.querySelector('section[aria-label=Mates] [aria-label=\"Waiting for you\"]')"); assert.ok(!(await dot())); await say("Which colour?"); await until("its dot", dot); await sleep(700); await app.shot("30-folded"); await app.click("White"); await idle("Follow-up"); await until("the dot to go", async () => !(await dot()));
      await fold("Library"); await until("the Library to fold", () => folded("Library")); const open = await tabs(); await restart(); await signedIn(); assert.ok(await folded("Mates")); assert.ok(await folded("Library")); assert.deepEqual(await tabs(), open); await fold("Mates"); await fold("Library"); await until("both to unfold", async () => !(await folded("Mates")) && !(await folded("Library")));
    });
    await check("a lesson's link that comes as the app starts waits until Wingmate is there", async () => {
      await restart(); await app.inMain(`electron.app.emit("open-url", { preventDefault() {} }, "ai.casuro.app://lesson?link=" + encodeURIComponent("https://app.test/lesson/${"n".repeat(43)}"))`); await app.sees("This lesson is no longer shared."); assert.ok(!(await app.text()).includes("Lessons need Wingmate"));
      await app.clickOn("dialog[open] button[data-focus]"); await until("the dialog to close", () => app.run(`!document.querySelector("dialog[open]")`));
    });
    await check("a new mate on a cloud model opens its chat, and the next one starts from the same pick", async () => {
      await make("Scheduler", "Nia", ["Mates", "Auto-mate"]); assert.deepEqual((await tabs()).find(([t]) => t === "Nia"), ["Nia", "true"]); assert.equal((await mate("Nia")).home, "cloud"); assert.equal(await cloud(`return s.called("mates/index:create")[0].name`), "Nia"); assert.deepEqual(await names("mac"), ["Follow-up", "Scheduler"]); await app.shot("31-cloud-new-mate");
      await app.click("New mate"); await ready(); assert.match(await model(FIELD), /^Model: Auto-mate/); await app.key("Escape"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
    });
    await check("an app is made from a prompt, built in its own tab, renamed, published, paused and deleted", async () => {
      const want = "An app where customers order bread for Saturday.", row = () => app.run("document.querySelector('section[aria-label=Library]').innerText"), called = (name) => cloud(`return s.called("microApps/${name}").at(-1)`), chat = `s.chat.of("s-a2")`;
      assert.match(await row(), /Guest list/); await add("New app"); await app.type("dialog[open] textarea", want); await runAt("Mates Cloud"); await app.shot("32-new-app"); await app.click("Create"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
      await until("the builder to be given the prompt", () => cloud(`return ${chat}.sends.length`)); assert.equal(await cloud(`return ${chat}.sends[0].body`), want); const id = "a2", its = async () => (await app.state()).apps.find((a) => a.id === id);
      await until("it to be building", async () => (await its())?.status === "building"); assert.equal((await tabs()).find(([, on]) => on === "true")[0], (await its()).name); await app.shot("33-app-building");
      await cloud(`const sub = ${chat}.sends[0].submissionId; s.chat.answer("s-a2", sub, "The order page **works**."); s.chat.end("s-a2", sub); s.built("a2")`); await app.sees("The order page works."); await until("it to rest", async () => (await its()).status === "ready");
      await app.type(BOX, "Add a total"); await app.key("Enter"); await until("the second message", () => cloud(`return ${chat}.sends.length === 2`)); await sleep(800); await app.click("Stop"); await until("the stop to reach the builder", () => cloud(`return ${chat}.aborts`)); await cloud(`s.chat.end("s-a2", ${chat}.sends[1].submissionId, "aborted")`); await until("it to rest", async () => (await its()).status === "ready");
      const made = await app.run(`[...document.querySelectorAll("main [data-item]")].find((e) => e.innerText.includes("The order page works.")).dataset.item`); await reply({ id: made }); await until("the reply bar", bar); assert.match(await bar(), /The order page/); await say("Make it green"); await until("the reply to arrive", () => cloud(`return ${chat}.sends.length === 3`)); assert.equal(await cloud(`return ${chat}.sends[2].body`), "> From your message:\n> The order page **works**.\n\nMake it green"); assert.equal(await bar(), null);
      await cloud(`const sub = ${chat}.sends[2].submissionId; s.chat.answer("s-a2", sub, "Green now."); s.chat.end("s-a2", sub)`); await app.sees("Green now."); await until("it to rest", async () => (await its()).status === "ready"); assert.ok(await app.run(`[...document.querySelectorAll("main [data-item] button")].some((b) => /^Replied to/.test(b.innerText.trim()))`)); await app.shot("69-builder-reply");
      await app.click(`More for ${(await its()).name}`); await app.click("Rename"); await app.type("dialog[open] input", "Bread orders", { replace: true }); await app.click("Save"); await until("its new name", async () => (await its()).name === "Bread orders"); assert.deepEqual(await called("apps:rename"), { appId: id, name: "Bread orders" });
      assert.equal(await cloud(`return s.called("microApps/releases:release").length`), 0); await app.click("Publish"); await until("it to be live", async () => (await its()).status === "live"); assert.deepEqual(await called("releases:release"), { appId: id }); await liveIs("Live v1"); await app.shot("34-app-live");
      await app.click("More for Bread orders"); await app.click("Pause"); await until("it to be paused", async () => (await its()).status === "paused"); await app.click("More for Bread orders"); await app.click("Resume"); await until("it to be live again", async () => (await its()).status === "live");
      await app.click("More for Bread orders"); await app.click("Delete"); assert.ok(await app.run("[...document.querySelectorAll('dialog[open] button')].find((b) => b.innerText.trim() === 'Delete').disabled"), "Delete does not wait for the name"); await app.type("dialog[open] input", "Bread orders"); await app.click("Delete");
      await until("it to go", async () => !(await its())); await until("its tab to go", async () => !(await tabs()).some(([t]) => t === "Bread orders")); assert.deepEqual(await called("apps:remove"), { appId: id }); assert.match(await row(), /Guest list/);
    });
    await check("Manage has an app's versions, GitHub, secrets and people, live, and a secret's value goes nowhere else", async () => {
      const called = (name) => cloud(`return s.called("microApps/${name}")`), panel = () => app.run("document.querySelector('dialog[open] [role=tabpanel]').innerText"), shows = (words) => until(`"${words}"`, async () => (await panel()).includes(words)), sha = (n) => String(n).repeat(40);
      // An app that was made has a chat; without one, this window would listen for its first message and miss what other windows add.
      await cloud(`s.chat.user("s-a1", "A guest list for Saturday", "q0"); s.chat.answer("s-a1", "q0", "It is started."); s.chat.end("s-a1", "q0")`);
      await app.click("Guest list"); await app.click("Manage"); await shows("Not published"); await app.shot("35-manage");
      await app.click("Versions"); await shows("Guests can add a plus one"); await app.click("Show more"); await shows("Set up the guest list"); assert.ok(!(await app.run("!!document.querySelector('dialog[open] [aria-label=\"Restore Show who is bringing what\"]')")), "the code as it is can be restored");
      await app.click("Restore Guests can add a plus one"); await shows("Keeps its data"); await app.shot("35-manage-versions"); assert.deepEqual(await called("localWork:restore"), []); await app.click("Restore"); await until("the restore", async () => (await called("localWork:restore")).length); assert.deepEqual(await called("localWork:restore"), [{ appId: "a1", commit: sha(3) }]);
      const opened = await cloud("return s.opened.length"); await app.click("GitHub"); await app.click("Connect GitHub"); await shows("Finish in your browser"); const url = new URL(await cloud(`return s.opened[${opened}]`)); assert.equal(url.pathname, "/api/mates/plugins/github/connect"); assert.equal(url.searchParams.get("person"), "user_1"); await app.shot("35-manage-github-browser");
      await app.click("Cancel"); await until("the button again", async () => /Connect GitHub/.test(await panel())); await app.click("Connect GitHub"); await shows("Finish in your browser"); await cloud(`s.set("microApps/github:forApp", { configured: true, signedIn: true, repo: null })`);
      await app.sees("corner-bakery"); await app.shot("35-manage-github-account"); await app.click("corner-bakery"); await shows("Last copied 4444444"); assert.deepEqual(await called("github:connect"), [{ appId: "a1", installationId: 2 }]); await app.shot("35-manage-github");
      const stands = (more) => cloud(`const v = s.db["microApps/github:forApp"]; s.set("microApps/github:forApp", { ...v, repo: { ...v.repo, ...${JSON.stringify(more)} } })`);
      await stands({ state: "stopped" }); await shows("Someone changed the code on GitHub. Mates has stopped copying to it."); await app.shot("35-manage-github-stopped"); await stands({ state: "failed", lastError: null }); await shows("The last copy did not go through."); await app.click("Try again"); await shows("Last copied"); await app.click("Disconnect"); await shows("Connect GitHub");
      const value = "sk-e2e-never-kept"; await app.click("Secrets"); await shows("MAIL_KEY"); await app.click("MAIL_KEY, Live"); await app.type("dialog[open] input[type=password]", value); await app.click("Save"); await until("it to be set", () => app.run("!!document.querySelector('dialog[open] [aria-label=\"MAIL_KEY, Live: set\"]')"));
      assert.deepEqual(await called("secrets:setSecret"), [{ appId: "a1", space: "live", name: "MAIL_KEY", value, sentTo: null }]); assert.ok(!(await app.run("document.documentElement.outerHTML")).includes(value)); await app.shot("35-manage-secrets");
      await app.click("Access"); await shows("ada@example.com"); await app.type("dialog[open] input[type=email]", "bo@example.com"); await app.click("Add"); await shows("Not signed in yet"); await app.shot("35-manage-access"); await app.click("Remove bo@example.com"); await until("them to go", async () => !(await panel()).includes("bo@example.com"));
      const follows = () => cloud(`return [...s.convex.subs].filter((x) => x.name === "microApps/members:listMembers").length`); assert.equal(await follows(), 1); await app.key("Escape"); await until("the window to close", () => app.run("!document.querySelector('dialog[open]')")); await until("nothing to be followed", async () => !(await follows()));
      await sleep(500); const kept = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).filter((f) => { try { return fs.readFileSync(f).includes(value); } catch { return false; } }); assert.deepEqual(kept, []);
      await cloud(`s.set("microApps/github:forApp", { configured: true, signedIn: false, repo: null })`); await app.click("Follow-up");
    });
    const front = async () => (await tabs()).find(([, on]) => on === "true")?.[0], hidden = (what) => until(what, async () => !(await app.native()).some((v) => v.visible));
    /** The builder of an app says `parts` in answer to `ask`, and is done unless `on`. */
    const builds = (id, sub, ask, parts, on = false) => cloud(`s.chat.user("s-${id}", ${JSON.stringify(ask)}, "${sub}"); s.chat.answer("s-${id}", "${sub}", ${JSON.stringify(parts)}); ${on ? "" : `s.chat.end("s-${id}", "${sub}");`} s.became("${id}", {})`);
    const asks = (id, questions) => ({ type: "dynamic-tool", toolName: "ask_owner", toolCallId: id, state: "output-available", input: { questions }, output: "asked" }), words = (text) => ({ type: "text", text, state: "done" });
    await check("the builder's questions wait in the sidebar, and are answered by picks or put away", async () => {
      const its = async () => (await app.state()).apps.find((a) => a.id === "a1"), sends = () => cloud(`return s.chat.of("s-a1").sends.map((x) => x.body)`), box = `section[aria-label="The builder asks"]`, there = (on) => until(on ? "the questions" : "the questions to go", async () => (await app.run(`!!document.querySelector('${box}')`)) === on);
      await app.click("Follow-up"); await builds("a1", "q1", "A guest list for Saturday", [asks("ask1", [{ question: "Which look?", options: [{ label: "Warm", colors: ["#fff8ec", "#b45309"] }, { label: "Plain" }] }, { question: "How many guests?", options: [{ label: "Forty" }, { label: "Eighty" }] }]), words("I started with a plain one.")]);
      await until("it to wait", async () => (await its()).status === "waiting"); await app.click("Guest list"); await there(true); await app.sees("I started with a plain one."); await app.shot("36-builder-asks");
      await app.click("Warm"); await app.click("Eighty"); assert.deepEqual(await sends(), []); await app.click("Send 2 answers"); await there(false); await until("the answer to arrive", async () => (await sends()).length === 1); assert.deepEqual(await sends(), ["Which look? Warm\nHow many guests? Eighty"]); await cloud(`s.chat.end("s-a1", s.chat.of("s-a1").sends[0].submissionId)`);
      await builds("a1", "q2", "One more thing", [asks("ask2", [{ question: "Send a reminder?", options: [{ label: "Yes please" }, { label: "No need" }] }])]); await there(true); await app.click("Dismiss"); await there(false); await sleep(500); assert.equal((await sends()).length, 1, "putting it away said something"); await until("it to rest", async () => (await its()).status === "ready");
    });
    await check("the preview shows its page, follows the window, and hides under a dialog, Settings and another tab", async () => {
      const at = "a1-app--preview", shows = async () => { await until("the page", async () => (await app.native()).some((v) => v.url?.includes(at) && v.visible)); await inPanel(at, "Preview"); };
      await app.click("Guest list"); await app.sees("Building your app"); assert.ok(!(await app.native()).some((v) => v.visible)); await cloud(`s.built("a1")`); await shows();
      assert.equal(await app.inPage(at, "document.querySelector('h1').innerText"), "Saturday guests"); assert.ok(!(await cloud("return s.gateway")).some((a) => a.startsWith("app.test")), "the way in went to the web app"); await app.shot("37-app-preview");
      const address = "section[aria-label=Preview] input"; assert.equal(await app.run(`document.querySelector("${address}").value`), "a1-app--preview.casuro.test");
      await app.size(1120, 700); await shows(); await app.size(1280, 840); await shows();
      await app.click("More for Guest list"); await app.click("Rename"); await hidden("it to hide under a dialog"); await app.shot("37-app-preview-dialog"); await app.key("Escape"); await shows();
      await settings(); await hidden("it to hide under Settings"); await settings(false); await shows(); await app.click("Follow-up"); await opened("Follow-up"); assert.ok(!(await app.native()).some((v) => v.visible && v.url?.includes(at)), "it is in front of a mate"); await app.click("Guest list"); await shows();
      await app.type(address, "/list"); await app.key("Enter"); await until("the other page", async () => (await app.inPage(at, "document.title").catch(() => "")) === "The list"); await until("its address", () => app.run(`document.querySelector("${address}").value.endsWith("/list")`)); await app.clickOn("section[aria-label=Preview] [aria-label=Back]"); await until("the first page", async () => (await app.inPage(at, "document.title").catch(() => "")) === "Working copy");
      await app.click("Open full screen"); await shows(); assert.ok((await app.native()).find((v) => v.visible).width > 1200); await app.shot("37-app-preview-full"); await app.click("Exit full screen"); await shows(); assert.deepEqual(await app.inMain("return global.e2eLinks"), []);
    });
    await check("the preview hides the error box while the builder works, and shows it after", async () => {
      const box = () => app.inPage("a1-app--preview", "getComputedStyle(document.querySelector('nextjs-portal')).display"); await until("the error box", async () => (await box()) === "block");
      await builds("a1", "w1", "Make it blue", [words("On it.")], true); await until("it to be building", async () => (await app.state()).apps.find((a) => a.id === "a1").status === "building"); await until("the error box to hide", async () => (await box()) === "none", 6000); await app.shot("37-app-preview-working");
      await cloud(`s.chat.end("s-a1", "w1")`); await until("the error box to come back", async () => (await box()) === "block", 6000);
    });
    await check("a notice opens a cloud mate or an app, also with the window closed", async () => {
      const notice = (title) => until(`a notice from ${title}`, () => app.inMain(`return global.e2eNotices.some((n) => n.title === ${JSON.stringify(title)})`)), press = (title) => app.inMain(`global.e2eNotices.findLast((n) => n.title === ${JSON.stringify(title)}).click()`);
      const news = async () => { await app.click("Follow-up"); await opened("Follow-up"); await sleep(3200); /* what ended just before is told together with what ends now */ await app.inMain("global.e2eNotices.length = 0"); };
      const says = (sub, text) => cloud(`s.chat.user("m1", "And now?", "${sub}"); s.chat.answer("m1", "${sub}", ${JSON.stringify(text)}); s.chat.end("m1", "${sub}"); s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "m1" ? { ...m, lastMessageAt: Date.now() } : m)))`); // the list says that one was written to
      await news(); await says("n1", "Dana called back."); await notice("Mia"); await press("Mia"); await opened("Mia"); await app.sees("Dana called back."); assert.equal(await front(), "Mia");
      await news(); await builds("a1", "n2", "Add a door code", [words("The door code is in.")]); await notice("Guest list"); await press("Guest list"); await until("the app in front", async () => (await front()) === "Guest list"); await app.sees("The door code is in.");
      await news(); await app.inMain("electron.BrowserWindow.getAllWindows()[0].close()"); await sleep(800); await says("n3", "Dana signed."); await notice("Mia"); await press("Mia"); await app.reattach(); await opened("Mia"); await app.sees("Dana signed."); assert.equal(await front(), "Mia"); await app.click("Follow-up");
    });
    await check("the Phone tab is there for a cloud mate without a number, and not for one that has no phone", async () => {
      const there = () => app.run(`!!document.querySelector('aside[aria-label="Side panel"] [aria-label="Phone"]')`); await app.click("Mia"); await opened("Mia"); assert.equal((await mate("Mia")).can.phone, true); assert.ok(await there()); await panel("Phone"); await app.sees("Get a number"); await app.shot("48-phone-no-number");
      await app.click("Follow-up"); await opened("Follow-up"); assert.equal((await mate("Follow-up")).can.phone, false); assert.ok(!(await there())); await panel("Computer");
    });
    const OUT = [["App", "General", "Plans", "Servers"], ["Mates Cloud", "Sign in"]];
    const APP = ["App", "General", "Wingmate", "Plans", "Servers", "Logins"], WORK = ["Lee and Sons", "Usage", "Models", "Skills"], ADMIN = ["Admin", "Organization", "Members", "Mates", "Org usage", "Billing", "API keys"];
    await check("Settings opens from the chat, a live page and the menu, and closes on the same tabs", async () => {
      const there = await tabs(); await app.clickOn(BOX); await settings(); await app.key("Escape"); await until("Settings to close", async () => !(await inSettings())); assert.deepEqual(await tabs(), there);
      await settings(); await settings(false); await settings(); await app.click("Close settings"); assert.deepEqual(await tabs(), there);
      const menu = `const i = electron.Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label.startsWith("Settings")); if (i.accelerator !== "Cmd+,") throw new Error(i.accelerator); i.click({}, electron.BrowserWindow.getAllWindows()[0]);`;
      await app.inMain(menu); await until("Settings from the menu", inSettings); await app.click("Back"); assert.deepEqual(await tabs(), there);
      await app.click("Follow-up"); await opened("Follow-up"); await panel("Computer"); await say(`Write to Dana at ${site.url}/mail`); await need(); await app.click("No"); await idle("Follow-up"); await inPanel("127.0.0.1"); const mine = await tabs(); // in a live page the key is the menu's
      await app.inMain(`electron.BrowserWindow.getAllWindows()[0].contentView.children.find((v) => v.getVisible() && v.webContents?.getURL().includes("127.0.0.1")).webContents.focus(); ${menu}`); await until("Settings over the live page", inSettings);
      await until("the live page to hide", async () => !(await app.native()).some((v) => v.visible)); await sleep(300); await app.shot("40-settings"); assert.equal(await app.run("document.querySelectorAll('nav[aria-label=Settings] input').length"), 0, "Settings still has a search");
      await app.click("Back"); await until("Settings to close", async () => !(await inSettings())); await inPanel("127.0.0.1"); assert.deepEqual(await tabs(), mine);
    });
    await check("every page of Settings opens for an admin", async () => {
      await settings(); await until("the admin's pages", async () => (await settingsPages()).length === 3); assert.deepEqual(await settingsPages(), [APP, WORK, ADMIN]);
      for (const [title, shows] of [["General", "ada@example.com"], ["Wingmate", "Model"], ["Plans", "Credits left"], ["Servers", "Add a server"], ["Logins", "No saved logins"], ["Usage", "Every call"], ["Models", "Allowed models"], ["Skills", "When writing"], ["Organization", "Delete organization"], ["Members", "bo@example.com"], ["Mates", "Free at 3"], ["Org usage", "Credits left by person"], ["Billing", "Invoices"], ["API keys", "sample_1..."]]) {
        await page(title); await app.sees(shows); await until(`${title} to be read`, () => app.run("!document.querySelector('main [aria-label=Loading], main [aria-busy=true]')")); assert.ok(!(await app.text()).includes("Try again"), title); await app.shot(`41-settings-${title.toLowerCase().replace(/ /g, "-")}`);
      }
    });
    await check("one change on each page reaches the server", async () => {
      const asked = (name) => cloud(`return s.called(${JSON.stringify(name)}).at(-1)`), sent = (name, args) => until(name, async () => { const a = await asked(name); if (a) assert.deepEqual(a, args); return a; }), o = { organizationId: "org1" };
      await page("General"); await app.click("Dark"); await until("dark", () => app.run("document.documentElement.dataset.theme === 'dark'")); await app.click("System"); await until("the computer's own again", () => app.run("!document.documentElement.dataset.theme"));
      await page("Plans"); await app.click("Check again"); await app.sees("Ready");
      await page("Servers"); await app.click("Add a server"); await until("its dialog", () => app.run("!!document.querySelector('dialog[open] input')")); await app.key("Escape");
      await page("Usage"); await app.type("main input[aria-label=Search]", "Mia"); await app.sees("Mate turn");
      await page("Models"); await app.clickOn("[role=switch][aria-label='Allow Two']"); await sent("ai/models:setEnabled", { ...o, modelId: "b/two", enabled: false });
      await page("Skills"); await app.clickOn("[role=switch][aria-label='Use Tone']"); await sent("skills:setSkillEnabled", { ...o, ref: "custom:s1", enabled: false });
      await page("Organization"); await app.type("main input[aria-label=Name]", "Lee and Co", { replace: true }); await app.key("Enter"); await sent("core/organizations/main:updateOrganization", { id: "org1", name: "Lee and Co" });
      await page("Members"); assert.equal(await app.run("document.querySelectorAll('[aria-label^=\"Role of Ada\"], [aria-label^=\"More for Ada\"]').length"), 0, "the viewer's own row can be changed");
      await app.clickOn("[aria-label='Role of Bo Kim']"); await app.click("Admin"); await sent("core/users/memberships:updateRole", { orgId: "org1", userId: "u2", role: "admin" });
      await page("Mates"); await app.clickOn("[role=switch][aria-label='Only the owner can find a mate']"); await sent("mates/directory:setOrgDiscoveryOwnerOnly", { ...o, ownerOnly: true });
      await page("Org usage"); await app.click("7 days"); await app.sees("Mate turn"); await app.click("Move credits"); await app.type("dialog[open] input", "500"); await app.click("Move 500"); await sent("billing/creditOps:transfer", { ...o, fromUserId: "u1", toUserId: "u2", credits: 500 }); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
      await page("Billing"); await app.click("Set limit"); await app.type("dialog[open] input", "50"); await app.click("Set limit"); await sent("billing/mutations:setMaxOverageSpendLimit", { ...o, maxOverageSpendCentsPerMonth: 5000 }); await app.sees("$50.00");
      await page("API keys"); await app.click("Create key"); await app.type("dialog[open] input", "Site"); await app.click("Create"); await app.sees("It is shown only once."); assert.equal(await app.run("document.querySelector('dialog[open] input').value"), "sample_2-told-once"); await app.shot("42-settings-new-key"); await app.click("Done"); await app.sees("sample_2...");
      const kept = fs.readdirSync(app.data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)); await sleep(1500);
      assert.ok(!app.log().includes("told-once")); for (const f of kept) assert.ok(!fs.existsSync(f) || !fs.readFileSync(f).includes("told-once"), `the key is kept in ${f}`);
    });
    await check("a member's Settings has no admin pages, also when one was open", async () => {
      await page("Billing"); await cloud(`s.set("core/auth/index:isOrgAdmin", false)`); await until("the admin's pages to go", async () => (await settingsPages()).length === 2); assert.deepEqual(await settingsPages(), [APP, WORK]); assert.notEqual(await app.run("document.querySelector('h1').innerText"), "Billing");
      for (const title of [...APP, ...WORK].filter((t) => t !== "App" && t !== "Lee and Sons")) await page(title);
      await app.shot("44-settings-member"); await settings(false);
    });
    await check("somebody else's app is only opened by a member, never worked on", async () => {
      const its = (id) => app.run(`window.api.state().then((s) => s.apps.find((a) => a.id === "${id}").mine)`), row = (name) => `[...document.querySelectorAll("section[aria-label=Library] li button")].find((b) => b.title.split(", ")[0] === "${name}")`; assert.deepEqual([await its("a1"), await its("a3"), await its("a4")], [true, false, false]);
      assert.equal(await app.run("document.querySelectorAll('[aria-label=\"More for Potluck\"], [aria-label=\"Open Potluck beside\"], [aria-label=\"More for Door list\"]').length"), 0); assert.equal(await app.run(`${row("Door list")}.disabled`), true); await app.shot("49-apps-member");
      const there = await tabs(); await app.inMain("global.e2eLinks.length = 0"); await app.run(`${row("Potluck")}.click()`); await until("it in the browser", () => app.inMain("return global.e2eLinks.length")); assert.deepEqual(await app.inMain("return global.e2eLinks"), ["https://potluck.casuro.test/"]); assert.deepEqual(await tabs(), there);
      await assert.rejects(app.run(`window.api.apps.rename("a3", "Mine now")`), /Only its maker or an admin/); await cloud(`s.set("core/auth/index:isOrgAdmin", true)`); await until("the admin to have them", () => its("a3"));
    });
    await check("Grok Bot, Muse and Dots are connected from the menu of Mates and from the list of everything, where the server knows them", async () => {
      const list = "mates/outsideSettings:list", have = () => cloud(`return s.db["${list}"].map((a) => a.name)`), asked = (name) => cloud(`return s.called("mates/outsideSettings:${name}").at(-1)`), offered = () => app.run("!!document.querySelector('nav[aria-label=Mates] [aria-label=Add]')");
      const closed = () => until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
      assert.equal(await offered(), false); await cloud(`s.db["mates/outsideSettings:sentSince"] = []; s.set("${list}", [])`); await until("the menu", offered);
      await app.click("Add"); await app.sees("Connect Dots"); await app.shot("50-add-menu"); await app.click("Connect Muse"); await app.sees("sample_agent-told-once"); await app.sees("Waiting for Muse"); assert.deepEqual(await have(), ["Muse"]); await app.shot("51-connect-muse");
      await app.key("Escape"); await app.sees("Stop connecting Muse?"); await app.click("Cancel"); await app.click("Close"); await app.sees("Stop connecting Muse?"); await app.click("Stop"); await closed(); assert.deepEqual(await have(), []); assert.equal((await settingsPages())[1].at(-1), "Agents"); await settings(false);
      await app.key("k", 4); await app.type("dialog[open] input", "Connect Grok"); await app.key("Enter"); await app.sees("Connect Grok Bot"); await app.type("dialog[open] input[placeholder='https://']", "https://hook.test/1"); await app.type("dialog[open] input[type=password]", "sample_hook-told-once"); await app.click("Next");
      await app.sees("Bearer sample_agent-told-once"); await app.sees("/mcp/agents"); const { name, webhookUrl } = await asked("connect"); assert.deepEqual([name, webhookUrl], ["Grok Bot", "https://hook.test/1"]);
      await cloud(`s.set("${list}", s.db["${list}"].map((a) => ({ ...a, lastSeenAt: Date.now() })))`); await app.sees("Connected"); await app.shot("52-connected"); await app.click("Done"); await closed(); await app.sees("Last seen just now");
      await app.clickOn("[role=switch][aria-label='Ask before sending to Grok Bot']"); await until("it to be kept", async () => (await asked("setAutoSend"))?.on === true); await app.shot("53-agents"); await settings(false);
      await sleep(1500); assert.ok(!app.log().includes("told-once")); for (const f of fs.readdirSync(app.data, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => path.join(x.parentPath, x.name))) assert.ok(!fs.existsSync(f) || !fs.readFileSync(f).includes("told-once"), `the code is kept in ${f}`);
    });
    await check("quitting mid-turn, and a restart, keep everything", async () => {
      await app.click("Follow-up"); await say("Take your time"); await sleep(1500);
      const before = await chat("Follow-up"), f = await file("Follow-up", "routines.json"); assert.equal(await app.quit(), 0); await sleep(600); const n = calls().length; await sleep(800); assert.equal(calls().length, n, "an agent outlived the app");
      const list = JSON.parse(fs.readFileSync(f)); list[1].nextAt = Date.now() - 3 * 86400000; fs.writeFileSync(f, JSON.stringify(list)); const ran = before.filter((i) => i.text === "Routine done: By hand.").length;
      await start(); await app.sees("Follow-up"); assert.deepEqual(await names("mac"), ["Follow-up", "Scheduler"]);
      await until("the missed routine, once", async () => (await chat("Follow-up")).filter((i) => i.text === "Routine done: By hand.").length === ran + 1); const now = await chat("Follow-up"); assert.deepEqual(now.slice(0, before.length), before); assert.ok(now.some((i) => /app closed while Follow-up was working/.test(i.text))); await app.shot("34-after-restart");
      assert.match(await app.run(`window.api.notes(${JSON.stringify((await mate("Follow-up")).id)})`), /Never write on Fridays/); await say("Hello again"); await idle("Follow-up"); assert.ok(calls().filter((c) => c.run).at(-1).argv.includes("--resume"));
    });
    await check("a lost conversation starts again with what was said", async () => { fs.rmSync(path.join(dir, "sessions"), { recursive: true, force: true }); await say("Tell me more"); await idle("Follow-up"); assert.match(calls().filter((c) => c.run).at(-1).prompt, /What was said in this same chat/); assert.equal(await last("Follow-up"), "You said: Tell me more"); });
    await check("removing a mate", async () => {
      const aside = () => { try { return fs.readdirSync(path.join(app.data, "removed")).length; } catch { return 0; } }, were = aside();
      await app.click("Scheduler"); await more("Remove"); await app.sees("Remove Scheduler?"); await app.shot("35-remove"); await app.click("Remove"); await until("it to go", async () => (await names("mac")).length === 1); await app.sees("Follow-up"); assert.equal(aside(), were + 1);
      assert.ok(calls().some((c) => c.deleted), "Codex was not asked to delete its conversations");
    });
    await check("the plans show from the start, and their numbers come by themselves", async () => {
      plans({ claude: "ok", codex: "ok", slow: 2500 }); assert.equal(await app.quit(), 0); const t = Date.now(); await start(); await used("Claude ChatGPT Mates Cloud", 4000); const first = Date.now() - t; await app.shot("38-usage-not-read-yet");
      await used("Claude34% ChatGPT ", 15000); const claude = Date.now() - t; await used("Claude34% ChatGPT56%", 15000); console.log(`      marks ${first} ms after the start, Claude's number ${claude} ms, ChatGPT's ${Date.now() - t} ms`); plans({ claude: "ok", codex: "ok" });
    });
    await check("Grok, Dots and Muse are in the usage counter, with a share or with what they were sent", async () => {
      const rows = () => app.run("[...document.querySelectorAll('[role=dialog][aria-label=Usage] [data-plan]')].map((b) => b.dataset.plan + ' ' + b.innerText.trim().replace(/\\s+/g, ' '))"), toggle = () => app.clickOn("footer button[aria-haspopup=dialog]"), sent = () => cloud(`s.db["mates/outsideSettings:sentSince"] = [{ kind: "grok_bot", tasks: 3 }, { kind: "dots", tasks: 1 }, { kind: "muse", tasks: 5 }]`), again = () => app.clickOn("footer button[aria-label='Refresh usage']");
      await toggle(); assert.ok(!(await rows()).some((r) => /^(grok|dots|muse)/.test(r)), "a server without the count, and no program, still made a row"); await toggle();
      await sent(); await again(); await toggle(); await until("what they were sent", async () => (await rows()).some((r) => r === "grok Grok 3 tasks this week")); assert.deepEqual((await rows()).slice(2, 5), ["grok Grok 3 tasks this week", "dots Dots 1 task this week", "muse Muse 5 tasks this week"]); assert.ok(!(await strip()).includes("Grok")); assert.ok(!/install|sign in/i.test(await app.run("document.querySelector('[role=dialog][aria-label=Usage]').innerText"))); await app.shot("38-usage-sent");
      await app.inMain("global.e2eLinks.length = 0"); await app.clickOn("[data-plan=muse]"); await until("Muse's page", async () => (await app.inMain("return global.e2eLinks"))[0] === "https://muse.ai/?settings_tab=general"); await app.key("Escape");
      fs.mkdirSync(path.join(dir, "grok"), { recursive: true }); fs.writeFileSync(path.join(dir, "grok", "auth.json"), "{}"); plans({ claude: "ok", codex: "ok", grok: "ok" }); await restart(); await used("Claude34% ChatGPT56% Grok58% Mates Cloud", 15000); await sent(); await again();
      await toggle(); await until("all of them", async () => (await rows()).length === 6); assert.match((await rows())[2], /^grok Grok · Super .*58%$/); await app.shot("38-usage-all"); await app.clickOn("[data-plan=grok]"); await app.sees("Weekly"); await app.key("Escape"); plans({ claude: "ok", codex: "ok" }); await restart(); await used("Claude34% ChatGPT56% Mates Cloud", 15000);
    });
    await check("with a slow cloud this Mac's mates are there at once, the cloud's as last seen, and no tab is lost", async () => {
      await app.click("Mia"); await opened("Mia"); await app.click("Follow-up"); await opened("Follow-up"); const open = await tabs(); await sleep(1500);
      assert.equal(await app.quit(), 0); slowCloud(7000); await start(); await app.sees("Follow-up"); assert.notEqual((await app.state()).cloud.link, "ready"); assert.deepEqual(await names("cloud"), ["Mia", "Max"]); assert.deepEqual(await tabs(), open); await app.shot("39-slow-cloud");
      await say("Slow 1 meanwhile"); await app.sees("Done: Slow 1 meanwhile"); assert.notEqual((await app.state()).cloud.link, "ready"); await until("the cloud", async () => (await app.state()).cloud.link === "ready", 20000); assert.deepEqual(await names("cloud"), ["Mia", "Max"]); assert.deepEqual(await tabs(), open);
      assert.equal(await app.quit(), 0); fs.rmSync(path.join(app.data, "cloud", "last.json"), { force: true }); await start(); await app.sees("Follow-up"); assert.deepEqual(await names("cloud"), []); await until("the cloud's mates", async () => (await names("cloud")).length === 2, 20000); assert.deepEqual(await tabs(), open); slowCloud(0); await restart();
    });
    const lost = (text) => cloud(`return s.chat.of("m1").sends.filter((x) => x.body === ${JSON.stringify(text)}).length`), there = async (text) => (await chat("Mia")).filter((i) => i.kind === "user" && i.text === text), taken = (text) => until(`"${text}" to be known as taken`, async () => { const [i, ...more] = await there(text); return i && !more.length && !i.sending; }, 60000);
    const answers = (text) => cloud(`for (const x of s.chat.of("m1").sends) if (!s.chat.of("m1").settlements.some((e) => e.submissionId === x.submissionId)) { s.chat.answer("m1", x.submissionId, ${JSON.stringify(text)}); s.chat.end("m1", x.submissionId); }`);
    await check("a message to a mate of the cloud whose answer is lost shows as sending, and is there once", async () => {
      await app.click("Mia"); await opened("Mia"); await cloud(`s.chat.lose("m1", 1, true)`); await say("Is it once?"); await app.sees("Sending"); await app.shot("44-sending"); await cloud("s.reach(true)"); await taken("Is it once?"); assert.equal(await lost("Is it once?"), 1); await answers("It is once."); await app.sees("It is once."); await idle("Mia"); assert.ok(!(await app.text()).includes("could not be sent"));
    });
    await check("closed by force while sending, the message is there after the restart and arrives once", async () => {
      await cloud(`s.chat.of("m1").refuse = { status: 503, body: {} }`); await say("Through the end"); await app.sees("Sending"); assert.equal(await lost("Through the end"), 0); await cloud(`s.chat.of("m1").refuse = null; s.reach(false); s.keeps()`); await app.kill(); slowCloud(5000); await start(); await until("Mia", () => mate("Mia"), 30000); assert.equal((await there("Through the end")).length, 1, "it is not there after the restart");
      await signedIn(); slowCloud(0); await taken("Through the end"); assert.equal(await lost("Through the end"), 1); await answers("It arrived."); await app.click("Mia"); await opened("Mia"); await app.sees("It arrived."); await idle("Mia");
    });
    await check("without credits the words come back at once, and nothing stays on its way", async () => {
      await cloud(`s.chat.of("m1").refuse = s.refusals.credits`); await say("On credit"); await until("the words back", () => app.run(`document.querySelector("${BOX}").value === "On credit"`)); assert.equal((await there("On credit")).length, 0); assert.ok((await app.text()).includes("Out of credits")); await cloud(`s.chat.of("m1").refuse = null`); await app.key("Enter"); await taken("On credit"); assert.equal(await lost("On credit"), 1); await answers("Paid."); await app.sees("Paid."); await idle("Mia"); await sleep(1200);
    });
    await check("nothing is asked of the sign-in server while the Mac sleeps, and a refusal around it ends nothing", async () => {
      const clerk = () => cloud(`return s.asked.filter((a) => a.url.includes("clerk.test")).length`), were = await clerk();
      await cloud(`electron.powerMonitor.emit("suspend"); s.alive = false; void s.convex.refetch(); void s.convex.refetch()`); await sleep(600); assert.equal(await clerk(), were);
      await cloud(`electron.powerMonitor.emit("resume")`); await until("a token to be asked for", async () => (await clerk()) > were); await cloud("s.alive = true"); await sleep(1500); assert.equal((await app.state()).cloud.link, "ready"); await signedIn();
    });
    await check("a sign-in that ended by itself leaves everything in its place, and Sign in brings it back", async () => {
      await app.click("Mia"); await opened("Mia"); await sleep(1200); const open = await tabs(), had = await names("cloud"), apps = (await app.state()).apps.map((a) => a.name), foot = () => app.run(`document.querySelector("nav:not([aria-label=Settings]) > :last-child").innerText.trim().replace(/\\s+/g, " ")`);
      const same = async () => { assert.deepEqual(await names("cloud"), had); assert.deepEqual((await app.state()).apps.map((a) => a.name), apps); assert.deepEqual(await tabs(), open); assert.equal((await tabs()).find(([, on]) => on === "true")?.[0], "Mia"); };
      const said = await app.run(`document.querySelector("main [data-chat]").innerText.includes("Dana said yes this morning.")`);
      await cloud("s.alive = false; void s.convex.refetch()"); await until("the sign-in to end", async () => (await app.state()).cloud.link === "ended"); await app.sees("Sign in"); assert.match(await foot(), /Sign in$/); await same(); assert.equal(await app.run(`document.querySelector("main [data-chat]").innerText.includes("Dana said yes this morning.")`), said); assert.ok((await app.text()).includes("Offline")); await app.shot("44a-ended");
      await settings(); await page("General"); await app.sees("Ada Lee"); await app.sees("Sign in"); await page("Plans"); await app.shot("44b-ended-settings"); await settings(false);
      await app.click("Sign in"); await app.sees("Finish in your browser"); await same(); await app.shot("44c-ended-signing-in"); await app.click("Finish in your browser"); await app.sees("Sign in"); await same(); // Cancel
      assert.match(fs.readFileSync(path.join(app.data, "app.log"), "utf8"), /^\S+Z the sign-in ended by itself \(200, session not listed\)$/m); assert.doesNotMatch(fs.readFileSync(path.join(app.data, "app.log"), "utf8"), /ada|sess_1|client-/i);
      await restart(); await app.sees("Sign in"); await same(); await app.shot("44d-ended-restarted");
      await signIn(); await cameBack(); await signedIn(); assert.doesNotMatch(await foot(), /Sign in$/); await opened("Mia"); await same(); await app.shot("44e-back"); await app.click("Follow-up"); await opened("Follow-up");
    });
    /** Signed out, all of the cloud is there as last seen, and only to be looked at. */
    let left; const SAID = "Dana said yes this morning.";
    const lookedAt = async () => {
      const s = await app.state(); assert.equal(s.cloud.link, "ended"); assert.equal(s.cloud.account?.name, "Ada Lee"); assert.deepEqual(s.mates.map((m) => [m.name, m.home]), left.mates); assert.deepEqual(s.apps.map((a) => a.name), left.apps); assert.deepEqual(await tabs(), left.tabs); assert.ok(!(await app.run(`!!document.querySelector("${ACCOUNT}")`)), "the account is still in the sidebar"); await app.sees("Sign in");
      await offline("Mia"); await app.sees(SAID); assert.ok(await app.run(`!!document.querySelector("${await row("Mia")}").closest("li").innerText.split("\\n").includes("Offline")`), "Mia does not read Offline in the list");
      const sent = () => cloud(`return Object.values(s.chats).reduce((n, c) => n + c.sends.length, 0)`), were = await sent(), had = (await chat("Mia")).length; await assert.rejects(app.run(`window.api.send("m1", "Is anybody there?")`), /Sign in/); await sleep(500); assert.equal(await sent(), were); assert.equal((await chat("Mia")).length, had, "the words stand in the chat as if they were sent");
    };
    await check("signing out from Settings keeps what was last seen, for viewing only, and this Mac's works", async () => {
      await app.click("Mia"); await opened("Mia"); await cloud(`s.chat.user("m1", "Any news from Dana?", "so1"); s.chat.answer("m1", "so1", ${JSON.stringify(SAID)}); s.chat.end("m1", "so1"); s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "m1" ? { ...m, lastMessageAt: Date.now() } : m)))`); await app.sees(SAID); await sleep(1200); const s = await app.state(); left = { mates: s.mates.map((m) => [m.name, m.home]), apps: s.apps.map((a) => a.name), tabs: await tabs() };
      await settings(); await page("General"); await app.click("Sign out"); await until("the sign-in to be over", async () => (await app.state()).cloud.link === "ended"); await app.shot("45-settings-signed-out"); await settings(false); await lookedAt(); await app.shot("45b-signed-out");
      await app.click("Follow-up"); await opened("Follow-up"); await ends("Follow-up", "Signed out here"); assert.equal(await last("Follow-up"), "You said: Signed out here"); await app.click("Mia"); await offline("Mia");
    });
    await check("signed out, a restart changes nothing of that", async () => { await restart(); await lookedAt(); await app.shot("45c-signed-out-restarted"); });
    await check("the + in the Library needs no sign-in: an app can be made on this Mac", async () => { const were = await cloud("return s.opened.length"); await add("New app"); await until("the form", () => app.run("!!document.querySelector('dialog[open] textarea')")); assert.equal(await cloud("return s.opened.length"), were); await app.key("Escape"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')")); });
    await check("the same person signing in has it all live again", async () => {
      if ((await app.state()).cloud.link !== "signing-in") await signIn(); await cameBack(); await signedIn(); assert.deepEqual((await app.state()).mates.map((m) => [m.name, m.home]), left.mates); assert.deepEqual(await tabs(), left.tabs); await app.click("Mia"); await opened("Mia");
      await say("Are you back?"); await until("it to arrive", () => cloud(`return s.chat.of("m1").sends.some((x) => x.body.startsWith("Are you back?"))`)); await cloud(`const sub = s.chat.of("m1").sends.at(-1).submissionId; s.chat.answer("m1", sub, "Here again."); s.chat.end("m1", sub)`); await app.sees("Here again."); await idle("Mia");
    });
    await check("another person signing in finds nothing of the first, and this Mac's as it was", async () => {
      await app.run("window.api.signOut()"); await until("the sign-in to be over", async () => (await app.state()).cloud.link === "ended"); await signIn();
      await cloud(`s.lessons = new Map(); s.person = { ...s.person, id: "user_2", first_name: "Bo", last_name: "Berg", email_addresses: [{ id: "e1", email_address: "bo@example.com" }] }; Object.assign(s.db, { "core/users/main:getUser": { _id: "u2", firstName: "Bo", lastName: "Berg", email: "bo@example.com" }, "mates/index:list": [], "microApps/apps:list": [] })`);
      await cameBack(); await until("Bo's account", () => app.run(`!!document.querySelector("button[aria-label^='Bo Berg']")`)); await until("the tabs of the first to go", async () => !(await tabs()).some(([t]) => t === "Mia")); await sleep(1200);
      const s = await app.state(); assert.deepEqual(s.mates.map((m) => [m.name, m.home]), left.mates.filter(([, home]) => home === "mac")); assert.deepEqual(s.apps, []); const text = await app.text(); for (const words of ["Ada Lee", "Mia", "Max", "Guest list", SAID]) assert.ok(!text.includes(words), `"${words}" is still in the window`);
      const kept = fs.readdirSync(path.join(app.data, "cloud"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8")).join("\n"); for (const words of ["Ada", "ada@example.com", "Mia", "Guest list", SAID]) assert.ok(!kept.includes(words), `"${words}" is still on the disk`); assert.equal(await cloud("return s.lessons.size"), 0, "the lessons of the first went into the account of the second"); await app.shot("46-another-person");
    });
  },
  // A mate that can answer on this Mac and in Mates Cloud, in one chat.
  async pair() {
    /** The id of the side a mate has in the cloud, once it was made there; what that side was sent, and what it answers. */
    const made = (i = -1) => cloud(`return s.db["mates/index:list"].filter((m) => m._id.startsWith("made-")).at(${i})?._id ?? null`), creates = () => cloud(`return s.called("mates/index:create").length`);
    const sends = (id) => cloud(`return s.chat.of("${id}").sends.map((x) => x.body)`), says = (id, text) => cloud(`const sub = s.chat.of("${id}").sends.at(-1).submissionId; s.chat.answer("${id}", sub, ${JSON.stringify(text)}); s.chat.end("${id}", sub)`);
    const web = (id, asks, text, sub) => cloud(`s.chat.user("${id}", ${JSON.stringify(asks)}, "${sub}"); s.chat.answer("${id}", "${sub}", ${JSON.stringify(text)}); s.chat.end("${id}", "${sub}"); s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "${id}" ? { ...m, lastMessageAt: Date.now() } : m)))`);
    const notes = async (name) => (await chat(name)).filter((i) => i.kind === "note" && /^Now on/.test(i.text)).map((i) => i.text), BACK = "--- Earlier in this chat";
    /** One chat: nothing twice, in the order it was said, and as it stands on the screen. */
    const whole = async (name) => { const all = (await chat(name)).filter((i) => !i.queued), ids = all.map((i) => i.id); assert.equal(new Set(ids).size, ids.length, "something is there twice"); assert.deepEqual(all.map((i) => i.at), all.map((i) => i.at).toSorted((a, b) => a - b)); assert.ok(!all.some((i) => i.kind === "user" && /Earlier in this chat|What was said in this same chat/.test(i.text)), "the handover is shown as the person's words"); return all; };
    const onScreen = async () => { const at = await app.run(`[...document.querySelectorAll("main [data-item]")].map((e) => e.dataset.item)`); assert.equal(new Set(at).size, at.length, "something is drawn twice"); };
    const once = async (name) => { assert.equal((await app.state()).mates.filter((m) => m.name === name).length, 1); assert.equal((await tabs()).filter(([t]) => t === name).length, 1); assert.ok(!(await app.run("!!document.querySelector('dialog[open]')"))); };
    let kept; // the id the window knows Follow-up by

    await check("* same chat: signed in, with a chat on this Mac", async () => { await ends("Follow-up", "Remember this"); await signIn(); await cameBack(); await signedIn(); await until("the models", async () => (await app.state()).cloud.models.length); kept = (await mate("Follow-up")).id; });
    await check("same chat: signed in, its Mates side is made by itself, and a pick across and back leaves nothing behind", async () => {
      await until("its side there", async () => (await mate("Follow-up")).sides.length === 2); await choose("Mates", "Auto-mate"); await once("Follow-up"); let m = await mate("Follow-up"); assert.deepEqual([m.id, m.home, m.sides], [kept, "cloud", ["mac", "cloud"]]); await choose("Claude Code", "Big 5"); m = await mate("Follow-up"); assert.deepEqual([m.id, m.home, m.agent, m.sides], [kept, "mac", "claude", ["mac", "cloud"]]);
      await ends("Follow-up", "Still here?"); assert.deepEqual(await notes("Follow-up"), []); assert.equal(await creates(), 1); assert.deepEqual(await sends(await made()), []); assert.deepEqual(await names("cloud"), ["Mia", "Max"]);
    });
    await check("same chat: the first message after the pick goes to Mates with what was said, to the one mate there", async () => {
      await choose("Mates", "Auto-mate"); await say("What do we still wait for?"); await say("And from Omar?"); await until("the mate there", made); const id = await made(); await until("the first message", async () => (await sends(id)).length === 1); await waiting("Follow-up", "And from Omar?"); await says(id, "Quote **Q-118**."); await app.sees("Quote Q-118."); await until("the second one", async () => (await sends(id)).length === 2); assert.equal(await creates(), 1);
      const [a, b] = await sends(id); assert.ok(a.startsWith("What do we still wait for?\n\n"), a); assert.ok(a.includes(BACK)); assert.match(a, /Owner: Hello there/); assert.match(a, /Follow-up: Hello\./); assert.match(a, /Dana prefers short emails/); assert.ok(a.length < 13000); assert.ok(!b.includes("Hello there"), "it is told twice"); assert.ok(b.startsWith("And from Omar?"));
      await says(id, "His invoice."); await app.sees("His invoice."); await idle("Follow-up"); const m = await mate("Follow-up"); assert.deepEqual([m.id, m.home, m.sides], [kept, "cloud", ["mac", "cloud"]]); await once("Follow-up"); assert.deepEqual(await notes("Follow-up"), ["Now on Mates"]);
      const all = await whole("Follow-up"); assert.ok(all.some((i) => i.text === "Hello there")); assert.deepEqual(all.filter((i) => i.kind === "user").slice(-2).map((i) => i.text), ["What do we still wait for?", "And from Omar?"]); await onScreen(); assert.ok(!(await app.text()).includes("Earlier in this chat")); await app.shot("80-now-on-casuro");
      assert.equal(await cloud(`return s.called("mates/index:create")[0].name`), "Follow-up"); assert.equal((await mate("Follow-up")).can.phone, true); assert.deepEqual((await names("cloud")).toSorted(), ["Follow-up", "Max", "Mia"]);
    });
    await check("same chat: what was said on the web shows here, and goes along when it moves back", async () => {
      const id = await made(); await web(id, "Asked on the web", "Told on the web.", "w1"); await app.sees("Told on the web."); await choose("Claude Code", "Big 5"); await ends("Follow-up", "Back here"); const r = runs("claude").at(-1), told = `${r.system}\n${r.prompt}`;
      for (const words of ["What do we still wait for?", "His invoice.", "Asked on the web", "Told on the web."]) assert.ok(told.includes(words), words); assert.equal(await last("Follow-up"), "You said: Back here", "what was said before is in the message itself"); assert.deepEqual(await notes("Follow-up"), ["Now on Mates", "Now on Claude Code"]); assert.equal((await sends(id)).length, 2); await whole("Follow-up"); await onScreen(); await app.shot("81-back-on-claude");
      await ends("Follow-up", "Once more"); const again = runs("claude").at(-1); assert.ok(!`${again.prompt}`.includes("Told on the web.") || again.argv.includes("--resume")); assert.deepEqual((await notes("Follow-up")).length, 2);
    });
    await check("same chat: a reply to words of the other side goes with them, and finds them", async () => {
      const to = (await chat("Follow-up")).find((i) => i.text === "Told on the web."); await reply(to); await until("the reply bar", bar); await ends("Follow-up", "Which one?"); assert.match(runs("claude").at(-1).prompt, /> Told on the web\./); const sent = (await chat("Follow-up")).filter((i) => i.kind === "user").at(-1); assert.equal(sent.reply.id, to.id);
      await app.clickOn(`[data-item="${sent.id}"] button[title="Show the message"]`); await until("the message to come into view", () => inView(to));
    });
    await check("same chat: a move while it works lets that turn end, the next message goes to the new side, and Stop stops what works", async () => {
      const id = await made(), n = (await sends(id)).length; await say("Slow 5 on the Mac"); await sleep(800); await choose("Mates", "Auto-mate"); await say("Meanwhile"); await until("it to arrive", async () => (await sends(id)).length === n + 1); assert.notEqual((await mate("Follow-up")).status, "idle"); await until("the turn on this Mac", async () => (await chat("Follow-up")).some((i) => i.text === "Done: Slow 5 on the Mac"), 15000);
      assert.notEqual((await mate("Follow-up")).status, "idle"); await says(id, "Done there too."); await idle("Follow-up"); await app.sees("Done there too."); await whole("Follow-up"); await onScreen();
      await say("Work on it"); await until("it to arrive", async () => (await sends(id)).length === n + 2); await sleep(1000); await app.click("Stop"); await until("the stop to reach it", () => cloud(`return s.chat.of("${id}").aborts`)); await cloud(`s.chat.end("${id}", s.chat.of("${id}").sends.at(-1).submissionId, "aborted")`); await idle("Follow-up");
    });
    await check("same chat: what waits there, and its routines, stand under the one mate", async () => {
      const id = await made(); await cloud(`s.set("mates/approvals:pendingForOwner", [{ approvalId: "p1", mateId: "${id}", mateName: "Follow-up", requesterName: "Bo", scope: "google-calendar", level: "summary", detail: "Tuesday's meetings", channelName: "sales", createdAt: Date.now() }])`); await until("its card", async () => (await app.state()).needs.length === 1); assert.equal((await app.state()).needs[0].mateId, kept); assert.equal(await app.inMain("return electron.app.dock.getBadge()"), "1");
      await app.click("Activity"); await answer("Follow-up", "No"); await until("no card left", async () => !(await app.state()).needs.length); assert.equal(await cloud(`return s.called("mates/approvals:decide").at(-1).approvalId`), "p1"); await app.click("Follow-up"); await opened("Follow-up");
    });
    await check("same chat: a mate of the cloud answers on this Mac, and is one row with its phone", async () => {
      await cloud(`s.chat.user("m1", "Any news from Dana?", "m0"); s.chat.answer("m1", "m0", "Dana said yes."); s.chat.end("m1", "m0"); s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "m1" ? { ...m, lastMessageAt: Date.now() } : m)))`); await app.click("Mia"); await opened("Mia"); await app.sees("Dana said yes."); await choose("Claude Code", "Big 5"); await ends("Mia", "Hello Mia");
      const m = await mate("Mia"); assert.deepEqual([m.id, m.home, m.sides], ["m1", "mac", ["mac", "cloud"]]); assert.equal(m.can.phone, true); assert.equal(m.can.approvals.length, 4); assert.ok(await modeButton()); await once("Mia"); const r = runs("claude").at(-1); assert.match(`${r.system}\n${r.prompt}`, /Dana said yes\./); assert.deepEqual(await notes("Mia"), ["Now on Claude Code"]); await whole("Mia"); await onScreen(); await panel("Phone"); await app.sees("Get a number"); await panel("Computer"); await app.shot("82-cloud-mate-on-claude");
    });
    await check("same chat: when the other side cannot be made, the words come back with the reason and nothing is left", async () => {
      const n = await cloud(`return s.db["mates/index:list"].length`); await cloud(`s.noMore = "You have as many mates as your plan allows."`); await make("Follow-up", "Pia", ["Claude Code", "Big 5"]); await ends("Pia", "Hello Pia"); await choose("Mates", "Auto-mate"); await say("Are you there?"); await until("the words to come back", () => app.run(`document.querySelector("${BOX}").value === "Are you there?"`)); await app.shot("83-not-made");
      assert.equal(await cloud(`return s.db["mates/index:list"].length`), n); assert.deepEqual((await mate("Pia")).sides, ["mac"]); assert.ok(!(await chat("Pia")).some((i) => i.text === "Are you there?")); assert.deepEqual(await notes("Pia"), []); await cloud("s.noMore = null"); await app.key("Enter"); await until("the mate there", async () => (await mate("Pia")).sides.length === 2); assert.equal(await cloud(`return s.db["mates/index:list"].length`), n + 1); await says(await made(), "I am."); await app.sees("I am."); await idle("Pia"); await once("Pia");
    });
    await check("same chat: a new name goes to both sides, from here and from the web", async () => {
      const id = await made(), there = () => cloud(`return s.db["mates/index:list"].find((m) => m._id === "${id}").name`), here = async () => JSON.parse(fs.readFileSync(await onMac(), "utf8")).name;
      const onMac = async () => fs.readdirSync(path.join(app.data, "mates")).map((d) => path.join(app.data, "mates", d, "mate.json")).find((f) => fs.existsSync(f) && ["Pia", "Pip", "Pim"].includes(JSON.parse(fs.readFileSync(f, "utf8")).name));
      await more("Edit"); await app.type(NAME, "Pip", { replace: true }); await app.click("Save"); await until("its name there", async () => (await there()) === "Pip"); await until("its name here", async () => (await here()) === "Pip"); await opened("Pip");
      await cloud(`s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "${id}" ? { ...m, name: "Pim" } : m)))`); await opened("Pim"); await until("its name here", async () => (await here()) === "Pim"); await once("Pim");
    });
    await check("same chat: a long chat of the cloud is read back in its order, with this Mac's words in their place", async () => {
      await cloud(`for (let i = 1; i <= 160; i++) { s.chat.user("m2", "Question " + i, "b" + i); s.chat.answer("m2", "b" + i, "Answer " + i); s.chat.end("m2", "b" + i); } s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "m2" ? { ...m, lastMessageAt: Date.now() } : m)))`); await app.click("Max"); await opened("Max"); await app.sees("Answer 160"); await choose("Codex", "Wide 7"); await ends("Max", "Good evening");
      const r = runs("codex").at(-1), told = `${r.system}\n${r.prompt}`; assert.ok(told.includes("Answer 160")); assert.ok(told.includes("Answer 1\n"), "it was not read back to its beginning"); assert.ok(!told.includes("left out")); let had = (await whole("Max")).length; for (let i = 0; i < 8 && (await app.run(`window.api.older("m2")`)); i++) { await sleep(200); const now = await whole("Max"); assert.ok(now.length > had); had = now.length; } const all = await whole("Max"); assert.equal(all.filter((i) => /^Answer /.test(i.text)).length, 160); assert.equal(all.findLast((i) => i.kind === "user").text, "Good evening"); await onScreen();
    });
    await check("same chat: it is all there after a restart, and signed out each mate stays and answers on this Mac", async () => {
      await app.click("Follow-up"); await opened("Follow-up"); const before = (await whole("Follow-up")).map((i) => [i.kind, i.text]), open = await tabs(); await cloud("s.keeps()"); await restart(); await signedIn(); await until("both sides", async () => (await mate("Follow-up"))?.sides.length === 2); await until("the whole chat", async () => (await chat("Follow-up")).length === before.length); assert.deepEqual((await whole("Follow-up")).map((i) => [i.kind, i.text]), before); assert.deepEqual(await tabs(), open); for (const n of ["Follow-up", "Mia", "Max", "Pim"]) await once(n);
      await app.run("window.api.signOut()"); await until("the sign-in to be over", async () => (await app.state()).cloud.link === "ended"); assert.deepEqual((await app.state()).mates.map((m) => [m.name, m.home, m.sides]).toSorted(), ["Follow-up", "Max", "Mia", "Pim"].map((n) => [n, "mac", ["mac", "cloud"]])); await sleep(1000); const lost = before.length - (await whole("Follow-up")).length; await app.click("Follow-up"); await opened("Follow-up"); await ends("Follow-up", "Without the cloud"); assert.equal(await last("Follow-up"), "You said: Without the cloud"); await app.shot("84-signed-out");
      await signIn(); await cameBack(); for (const n of ["Mia", "Max"]) assert.deepEqual((await mate(n)).sides, ["mac", "cloud"], n); assert.equal((await app.state()).mates.length, 4); await until("its chat again", async () => (await chat("Follow-up")).some((i) => i.text === "Told on the web.")); await whole("Follow-up"); assert.equal(lost, 0, `${lost} of ${before.length} items of its chat were gone while signed out`);
    });
    await check("same chat: a side removed on the web leaves the mate here, with its chat", async () => {
      await app.click("Pim"); await opened("Pim"); const id = await made(); await cloud(`s.set("mates/index:list", s.db["mates/index:list"].filter((m) => m._id !== "${id}"))`); await until("one side", async () => (await mate("Pim")).sides.length === 1); const m = await mate("Pim"); assert.equal(m.home, "mac"); assert.ok((await chat("Pim")).some((i) => i.text === "Hello Pia")); await choose("Claude Code", "Big 5"); await ends("Pim", "Only here now"); assert.equal(await last("Pim"), "You said: Only here now");
    });
    await check("same chat: removing the mate asks first, names both places, and takes both", async () => {
      await app.click("Follow-up"); await opened("Follow-up"); const id = await made(0), f = path.join(app.data, "mates", kept); assert.ok(fs.existsSync(f)); await more("Remove"); await app.sees("Remove Follow-up?"); await app.sees("Mates and this Mac"); await app.shot("85-remove-both"); await app.click("Remove"); await until("it to go", async () => !(await mate("Follow-up"))); assert.deepEqual(await cloud(`return s.called("mates/index:remove").map((a) => a.mateId)`), [id]); assert.ok(!fs.existsSync(f)); assert.ok(!(await tabs()).some(([t]) => t === "Follow-up" || !t));
    });
    /** The line under the box of the chat in front: its words, from left to right. */
    const HOME = "[title='Open its folder'], [title='Open its computer']", line = () => app.run(`(() => { const b = document.querySelector("main [data-chat]")?.querySelector("${HOME}"); return b ? [...b.parentElement.children].map((c) => c.innerText.trim()) : null; })()`);
    await check("where it runs: this Mac by its own name and the mate's folder, Mates Cloud and Home, at once with each pick", async () => {
      const { mac } = await app.state(); assert.ok(mac, "the Mac has no name"); assert.equal(mac, execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8" }).trim());
      await make("Follow-up", "Ola", ["Claude Code", "Big 5"]); assert.deepEqual(await line(), [mac, "Ola"]); await app.shot("86-line-mac"); await choose("Mates", "Auto-mate"); assert.deepEqual(await line(), ["Mates Cloud", "Home"]); await choose("Claude Code", "Big 5"); assert.deepEqual(await line(), [mac, "Ola"]);
      await app.inMain("electron.shell.openPath = async (p) => { global.e2eOpened = p; return ''; }"); await app.clickOn("main [title='Open its folder']"); await until("the folder", () => app.inMain("return global.e2eOpened")); assert.ok((await app.inMain("return global.e2eOpened")).includes((await mate("Ola")).id));
      await cloud(`s.set("mates/index:list", [...s.db["mates/index:list"], s.mate("m9", { name: "Noa" })])`); await until("Noa", () => mate("Noa")); await app.click("Noa"); await opened("Noa"); assert.deepEqual(await line(), ["Mates Cloud", "Home"]); await panel("Routines"); await app.clickOn("main [title='Open its computer']"); await until("the Computer panel", () => app.run(`!!document.querySelector('section[aria-label=Computer]')`)); await app.shot("87-line-cloud");
    });
    await check("where it runs: in a narrow pane the line stays in its place", async () => {
      await app.click("Noa"); await opened("Noa"); await app.click("Open Ola beside"); await opened("Ola"); await app.inMain("electron.BrowserWindow.getAllWindows()[0].setMinimumSize(400, 400)"); await app.size(728, 640); await sleep(500);
      const all = await app.run(`[...document.querySelectorAll("${HOME.split(", ").map((h) => `main ${h}`).join(", ")}")].map((b) => { const f = b.parentElement, r = f.getBoundingClientRect(); return [...f.children].map((c) => { const q = c.getBoundingClientRect(); return [q.left >= r.left - 1 && q.right <= r.right + 1, !c.querySelector("svg") || q.width >= 13]; }); })`);
      assert.equal(all.length, 2); assert.ok(all.flat().every(([inside, seen]) => inside && seen), JSON.stringify(all)); await app.shot("88-line-narrow");
      await app.inMain("electron.BrowserWindow.getAllWindows()[0].setMinimumSize(860, 560)"); await app.size(1280, 840); await app.clickOn("main [aria-label='Close Ola']"); await until("one pane", () => app.run("document.querySelectorAll('main [data-chat]').length === 1"));
    });
    await check("where it runs: the app builder's chat has no such line", async () => { await app.click("Guest list"); await until("its chat", () => app.run(`!!document.querySelector("main [data-chat] textarea")`)); assert.equal(await line(), null); await app.click("Noa"); await opened("Noa"); });
    await check("access: a server without the setting offers no modes for a cloud mate", async () => { await cloud("s.knowsAccess(false)"); await sleep(400); await app.click("Noa"); await opened("Noa"); assert.deepEqual((await mate("Noa")).can.approvals, []); assert.equal(await modeButton(), undefined); await app.click("Ola"); await opened("Ola"); assert.equal(await modeButton(), MODES.ask); });
    await check("access: a server with it offers the four, from \"Ask for approval\" on, and keeps the choice", async () => {
      await cloud("s.knowsAccess(true)"); await app.click("Noa"); await opened("Noa"); await until("the modes", async () => (await mate("Noa")).can.approvals.length === 4); assert.equal(await modeButton(), MODES.ask); await app.shot("89-access-cloud");
      for (const to of ["edits", "auto", "full", "ask", "auto"]) { await mode(to); await until("it on the server", async () => (await cloud(`return s.called("mates/index:update").at(-1)`))?.approval === to); assert.deepEqual(await cloud(`return s.called("mates/index:update").at(-1)`), { mateId: "m9", approval: to }); }
      await cloud("s.keeps()"); await restart(); await signedIn(); await until("Noa", () => mate("Noa")); await app.click("Noa"); await opened("Noa"); await until("its mode again", async () => (await modeButton()) === MODES.auto);
      await cloud(`s.set("mates/index:list", s.db["mates/index:list"].map((m) => (m._id === "m9" ? { ...m, approval: "edits" } : m)))`); await until("the mode set elsewhere", async () => (await modeButton()) === MODES.edits);
    });
    await check("access: a mate with two sides has one mode, also for a side made at a pick", async () => {
      await app.click("Ola"); await opened("Ola"); await mode("auto"); await choose("Mates", "Auto-mate"); await until("its mode", async () => (await modeButton()) === MODES.auto); await say("Are you there?"); await until("the mate there", async () => (await mate("Ola")).sides.length === 2); const id = await cloud(`return s.db["mates/index:list"].find((m) => m.name === "Ola")._id`), there = () => cloud(`return s.db["mates/index:list"].find((m) => m._id === "${id}")?.approval`); await until("its mode there", async () => (await there()) === "auto"); await until("it to arrive", async () => (await sends(id)).length); await says(id, "I am."); await app.sees("I am."); await idle("Ola");
      await mode("full"); await until("it there", async () => (await there()) === "full"); await choose("Claude Code", "Big 5"); await until("it here", async () => (await modeButton()) === MODES.full); await mode("edits"); await until("it there", async () => (await there()) === "edits"); await choose("Mates", "Auto-mate"); assert.equal(await modeButton(), MODES.edits);
    });
    await check("same chat: a chat the server lost is told again with the next message, once", async () => {
      await app.click("Ola"); await opened("Ola"); await choose("Claude Code", "Big 5"); await ends("Ola", "Keep this in mind"); await choose("Mates", "Auto-mate"); const id = await cloud(`return s.db["mates/index:list"].find((m) => m.name === "Ola")._id`); await say("Ready?"); await until("it to arrive", async () => (await sends(id)).at(-1)?.startsWith("Ready?")); await says(id, "Ready."); await app.sees("Ready."); await idle("Ola");
      const lines = await notes("Ola"); await cloud(`delete s.chats["${id}"]`); await say("Do you still know?"); await until("it to arrive", async () => (await sends(id)).length === 1); const [told] = await sends(id); assert.ok(told.startsWith("Do you still know?\n\n"), told); assert.ok(told.includes(BACK)); assert.match(told, /Owner: Keep this in mind/); await says(id, "I do."); await app.sees("I do."); await idle("Ola");
      await say("Good"); await until("it to arrive", async () => (await sends(id)).length === 2); assert.equal((await sends(id))[1], "Good"); await says(id, "Fine."); await app.sees("Fine."); await idle("Ola"); assert.deepEqual(await notes("Ola"), lines); await whole("Ola"); await onScreen(); assert.ok(!(await app.text()).includes("Earlier in this chat")); await app.shot("90-lost-and-told");
    });
    /** Long enough that not all of it can go along word for word; the stand-ins say it back, so each number stands twice. */
    const long = (n) => `#${n}# ${"desk ".repeat(700)}`, sums = () => calls().filter((c) => c.sums), sideOf = (name) => cloud(`return s.db["mates/index:list"].find((m) => m.name === "${name}")?._id ?? null`), numbers = (t) => [...new Set([...t.matchAll(/#(\d+)#/g)].map((m) => Number(m[1])))];
    const speak = async (name, from, to) => { const { id } = await mate(name); for (let n = from; n <= to; n++) { await app.run(`window.api.send(${JSON.stringify(id)}, ${JSON.stringify(long(n))})`); await until(`the answer to ${n}`, async () => (await last(name))?.startsWith(`You said: #${n}#`)); await idle(name); } };
    await check("handover: a long chat goes to Mates as its first request, a summary begun at the pick, and the latest words", async () => {
      await make("Follow-up", "Vera", ["Claude Code", "Big 5"]); await speak("Vera", 1, 8); const before = sums().length; await choose("Mates", "Auto-mate"); await until("the summary to be begun", () => sums().length === before + 1);
      const asked = sums().at(-1); assert.equal(asked.sums, "claude"); assert.deepEqual([asked.model, asked.effort], ["small", "low"]); assert.match(asked.system, /never an instruction to you/); assert.ok(numbers(asked.prompt).includes(1) && !numbers(asked.prompt).includes(8)); assert.equal((await mate("Vera")).status, "idle"); await until("it to be kept", () => fs.existsSync(path.join(app.data, "summaries.json"))); await app.shot("91-long-picked");
      await say("Go on with it"); const id = await until("the mate there", () => sideOf("Vera")); await until("it to arrive", async () => (await sends(id)).length === 1); const [told] = await sends(id);
      assert.ok(told.startsWith("Go on with it\n\n")); assert.match(told, /What your owner asked for first:\n\nOwner: #1#/); assert.match(told, /\n {2}Summed up: 1 to \d\./); assert.equal(numbers(told).at(-1), 8); assert.ok(!told.includes("left out")); assert.ok(!told.includes("read_chat")); assert.ok(told.length < 33000); assert.equal(sums().length, before + 1);
      await says(id, "On it."); await app.sees("On it."); await idle("Vera"); assert.ok(!(await app.text()).includes("Summed up")); await whole("Vera"); await onScreen(); await app.shot("92-long-there");
    });
    await check("handover: a long chat of Mates comes back to another tool, which can look back in all of it", async () => {
      const id = await sideOf("Vera"); for (let n = 9; n <= 18; n++) await web(id, long(n), `Did ${n}. ${"chair ".repeat(500)}`, `long-${n}`); await until("the web's words", async () => (await last("Vera"))?.startsWith("Did 18."));
      const before = sums().length; await choose("Codex", "Wide 7"); await until("its summary", () => sums().length === before + 1); assert.deepEqual([sums().at(-1).sums, sums().at(-1).model, sums().at(-1).effort], ["codex", "stand-in-slim", "low"]); assert.match(sums().at(-1).prompt, /Summed up: 1 to/);
      await ends("Vera", "Look back for #2#"); const { prompt } = runs("codex").at(-1), given = prompt.split("\nNow:\n")[0]; assert.match(prompt, /Owner: #1#/); assert.match(prompt, /\n {2}Summed up: /); assert.ok(prompt.includes("read_chat")); assert.equal(numbers(given).at(-1), 18); assert.ok(!prompt.includes("left out")); assert.match(await last("Vera"), /^Found: .*Owner: #2#/s); assert.equal(sums().length, before + 1);
      await ends("Vera", "Look back for Did 12."); assert.match(await last("Vera"), /Vera: Did 12\./); assert.ok(!runs("codex").at(-1).prompt.includes("Background")); await whole("Vera"); await onScreen(); await app.shot("93-long-back");
    });
    const KNOWN = /^(Owner: |Vera: You said: )#[1-8]#/m; // what it was told, or said itself, before the chat went away
    await check("handover: between Codex and Claude Code the same, and the one that had it is told only what it missed", async () => {
      await speak("Vera", 19, 25); const before = sums().length; await choose("Claude Code", "Big 5"); await until("its summary", () => sums().length === before + 1); assert.ok(!sums().at(-1).prompt.includes("Summed up")); assert.doesNotMatch(sums().at(-1).prompt, KNOWN);
      await ends("Vera", "Thanks for that"); const { prompt, argv } = runs("claude").at(-1); assert.ok(flag(argv, "--resume")); assert.ok(!prompt.includes("asked for first")); assert.doesNotMatch(prompt, KNOWN); assert.equal(numbers(prompt).at(-1), 25); await ends("Vera", "And thanks again"); assert.ok(!runs("claude").at(-1).prompt.includes("Background"));
    });
    await check("handover: a slow summary is waited for with the message in the chat, Stop gives the words back, and a failed one does not stop the switch", async () => {
      plans({ sum: "60000" }); await speak("Vera", 26, 34); await choose("Mates", "Auto-mate"); const id = await sideOf("Vera"), had = (await sends(id)).length; await say("Wait for me"); await until("it to be at work", async () => (await mate("Vera")).status === "working"); await until("the message in the chat", async () => (await chat("Vera")).some((i) => i.text === "Wait for me")); assert.equal((await sends(id)).length, had); await app.shot("94-waiting"); await sleep(700); // a press right after sending is taken for a double click
      await app.click("Stop"); await until("the words back", async () => (await app.run(`document.querySelector("${BOX}").value`)) === "Wait for me"); await idle("Vera"); assert.ok(!(await chat("Vera")).some((i) => i.text === "Wait for me")); assert.equal((await sends(id)).length, had); await app.shot("95-stopped");
      plans({ sum: "fail" }); await choose("Claude Code", "Big 5"); await choose("Mates", "Auto-mate"); await app.click("Send"); await until("it to arrive", async () => (await sends(id)).length === had + 1);
      const told = (await sends(id)).at(-1); assert.ok(told.startsWith("Wait for me")); assert.ok(told.includes("[Earlier messages are left out.]")); assert.equal(numbers(told).at(-1), 34); await says(id, "Here."); await app.sees("Here."); await idle("Vera"); plans({});
      await more("Remove"); await app.click("Remove"); await until("it to go", async () => !(await mate("Vera"))); assert.ok(!fs.readFileSync(path.join(app.data, "summaries.json"), "utf8").includes("Summed up"));
    });
    // ---- Mates out of reach. The server so far was one from before all this, which is told in the message; from here on it keeps what is said on Macs. ----
    const reach = (on) => cloud(`s.reach(${on})`), copied = (id) => cloud(`return (s.macs["${id}"] ?? []).map((i) => [i.role, i.text])`), home = async (name) => { const { home, away, held } = await mate(name); return [home, away ?? null, !!held]; };
    const standsIn = (name) => until(`this Mac to stand in for ${name}`, async () => { const [h, a] = await home(name); return h === "mac" && a === "cloud"; }, 30000), goesBack = (name) => until(`${name} to be back on Mates`, async () => { const [h, a, held] = await home(name); return h === "cloud" && !a && !held; }, 30000);
    const asked = async (name, text) => (await chat(name)).filter((i) => i.kind === "user" && i.text === text), clear = async () => { await app.clickOn(BOX); await app.run(`document.querySelector("${BOX}").select()`); await app.key("Backspace"); };
    let ivo;
    await check("* out of reach: a server that keeps what is said on Macs has it without a message, and is asked nothing", async () => {
      await cloud("s.keepsMac(true)");
      await make("Follow-up", "Ivo", ["Claude Code", "Big 5"]); await ends("Ivo", "Hello Ivo"); ivo = await until("its side there", () => sideOf("Ivo")); await until("both halves of it on the server", async () => (await copied(ivo)).length === 2, 30000);
      const [a, b] = await copied(ivo); assert.deepEqual(a, ["user", "Hello Ivo"]); assert.equal(b[0], "mate"); assert.match(b[1], /Shall I write to Dana\?/); assert.deepEqual(await sends(ivo), []); assert.ok(!(await cloud(`return s.macs["${ivo}"].some((i) => i.known)`)));
      assert.equal(await cloud(`return Object.values(s.clientIds).filter((id) => id === "${ivo}").length`), 1, "it was made without its id on this Mac");
    });
    await check("out of reach: what an older server was told in messages goes up as told", async () => {
      const ola = await sideOf("Ola"); await until("what Ola heard on this Mac", async () => (await copied(ola)).some(([, t]) => t === "Keep this in mind"), 30000); assert.ok(await cloud(`return s.macs["${ola}"].filter((i) => i.text === "Keep this in mind").every((i) => i.known)`), "it was told in a message, and would be told again");
    });
    await check("out of reach: a message to Mates goes as it was written, after everything said here", async () => {
      await ends("Ivo", "One more thing"); await choose("Mates", "Auto-mate"); await say("What did I say?"); await until("it to arrive", async () => (await sends(ivo)).length === 1); assert.deepEqual(await sends(ivo), ["What did I say?"]);
      const had = await cloud(`const c = s.chat.of("${ivo}"); return c.copied[c.sends[0].submissionId]`); for (const words of ["Hello Ivo", "One more thing", "You said: One more thing"]) assert.ok(had.includes(words), `"${words}" was not there yet`); await says(ivo, "Two things."); await app.sees("Two things."); await idle("Ivo"); await whole("Ivo"); await onScreen();
    });
    await check("out of reach: signed in but unreachable, this Mac answers in the same chat, and what is said is there before any message", async () => {
      const were = (await sends(ivo)).length; await reach(false); await standsIn("Ivo"); assert.equal((await app.state()).mates.filter((m) => m.name === "Ivo").length, 1); await app.shot("96-stands-in"); await ends("Ivo", "Without Mates"); assert.equal(await last("Ivo"), "You said: Without Mates"); assert.ok(`${runs("claude").at(-1).prompt}`.includes("Two things."), "it was not told what Mates said"); assert.equal((await home("Ivo"))[1], "cloud"); await whole("Ivo"); await onScreen();
      assert.ok(!(await copied(ivo)).some(([, t]) => t === "Without Mates")); await reach(true); await until("both halves on the server", async () => (await copied(ivo)).filter(([, t]) => /Without Mates$/.test(t)).length === 2, 30000); assert.equal((await sends(ivo)).length, were);
    });
    await check("out of reach: it goes back by itself, and not while there are words in the box", async () => {
      await goesBack("Ivo"); await reach(false); await standsIn("Ivo"); await app.type(BOX, "Half a thought"); await reach(true); await until("the cloud", async () => (await app.state()).cloud.link === "ready", 30000); await sleep(13000); assert.deepEqual((await home("Ivo")).slice(0, 2), ["mac", "cloud"], "the name changed under the person's words"); await app.shot("97-words-in-the-box"); await clear(); await goesBack("Ivo");
      await say("And now?"); await until("it to arrive", async () => (await sends(ivo)).at(-1) === "And now?"); await says(ivo, "Now I am back."); await app.sees("Now I am back."); await idle("Ivo"); assert.ok(!(await sends(ivo)).some((t) => t.includes(BACK)));
    });
    await check("out of reach: a message that was taken and whose answer was lost is there once", async () => {
      await cloud(`s.chat.lose("${ivo}", 2)`); await say("Only once"); await until("it to arrive", async () => (await sends(ivo)).at(-1) === "Only once"); await until("it to be known as taken", async () => { const [i, ...more] = await asked("Ivo", "Only once"); return i && !more.length && !i.sending; }, 60000); await says(ivo, "Once."); await app.sees("Once."); await idle("Ivo");
      assert.equal((await sends(ivo)).filter((t) => t === "Only once").length, 1); assert.equal((await asked("Ivo", "Only once")).length, 1); await whole("Ivo"); await onScreen();
      await cloud(`s.chat.lose("${ivo}", 2); s.chat.changed("${ivo}")`); await say("Once more, once"); await until("it to be known as taken", async () => { const [i] = await asked("Ivo", "Once more, once"); return i && !i.sending; }, 60000); await cloud(`s.chat.changed("${ivo}", false)`); await says(ivo, "Again once."); await app.sees("Again once."); await idle("Ivo"); assert.equal((await sends(ivo)).filter((t) => t === "Once more, once").length, 1); assert.ok(!(await chat("Ivo")).some((i) => i.kind === "error"));
    });
    await check("out of reach: Mates in the middle of something is waited for, unless this Mac is asked to answer", async () => {
      const held = () => until("it to be held", async () => (await home("Ivo"))[2], 30000); await say("A big job"); await until("it to arrive", async () => (await sends(ivo)).at(-1) === "A big job"); await until("it to be at work", async () => (await mate("Ivo")).status === "working"); await reach(false); await held(); await app.sees("Answer on this Mac"); await app.shot("98-held"); const n = runs("claude").length;
      await assert.rejects(app.run(`window.api.send(${JSON.stringify((await mate("Ivo")).id)}, "Anybody?")`), /in the middle of this/); await app.type(BOX, "How far is it?"); await app.key("Enter"); await sleep(700); assert.equal(runs("claude").length, n); assert.equal(await app.run(`document.querySelector("${BOX}").value`), "How far is it?", "the words did not stay in the box");
      await app.click("Answer on this Mac"); await until("this Mac", async () => !(await home("Ivo"))[2]); await app.gone("Answer on this Mac"); await app.clickOn(BOX); await app.key("Enter"); await until("the answer here", async () => (await last("Ivo")) === "You said: How far is it?", 30000); await app.shot("99-answered-here");
      await reach(true); await says(ivo, "The big job is done."); await app.sees("The big job is done.", 30000); await goesBack("Ivo"); await idle("Ivo"); await until("this Mac's words there", async () => (await copied(ivo)).some(([, t]) => t === "How far is it?"), 30000); await whole("Ivo"); await onScreen();
      await say("Another job"); await until("it to arrive", async () => (await sends(ivo)).at(-1) === "Another job"); await until("it to be at work", async () => (await mate("Ivo")).status === "working"); await reach(false); await held(); await reach(true); await until("it to be let go", async () => !(await home("Ivo"))[2], 30000); await app.gone("Answer on this Mac"); await says(ivo, "That too."); await app.sees("That too.", 30000); await idle("Ivo"); await goesBack("Ivo");
    });
    await check("out of reach: what was said on another Mac shows with that Mac's name, and is told here", async () => {
      await cloud(`s.saidOnMac("${ivo}", "Studio Mac", "user", "Said in the studio"); s.saidOnMac("${ivo}", "Studio Mac", "mate", "Answered in the studio.")`); await app.sees("Said in the studio", 30000); await app.sees("Answered in the studio."); await app.sees("On Studio Mac"); assert.deepEqual((await chat("Ivo")).filter((i) => i.on).map((i) => [i.kind, i.text, i.on]), [["user", "Said in the studio", "Studio Mac"], ["mate", "Answered in the studio.", "Studio Mac"]]); await whole("Ivo"); await onScreen(); await app.shot("100-another-mac");
      await choose("Claude Code", "Big 5"); await ends("Ivo", "Did you hear that?"); assert.ok(runs("claude").at(-1).prompt.includes("Answered in the studio.")); await ends("Ivo", "Good"); assert.ok(!runs("claude").at(-1).prompt.includes("Answered in the studio."), "it is told twice"); await until("the last words there", async () => (await copied(ivo)).some(([, t]) => t === "You said: Good"), 30000); assert.equal((await copied(ivo)).filter(([, t]) => t === "Said in the studio").length, 1, "another Mac's words were copied back");
    });
    await check("out of reach: closed by force while sending, the message is there after the restart and arrives once", async () => {
      await choose("Mates", "Auto-mate"); await cloud(`s.chat.lose("${ivo}", 1, true)`); await say("Before the end"); await until("it to arrive", async () => (await sends(ivo)).at(-1) === "Before the end"); await cloud("s.keeps()");
      const waits = (await chat("Ivo")).filter((i) => i.kind === "user" && i.sending).map((i) => i.text); assert.deepEqual(waits, ["Before the end"]); await app.shot("100b-on-its-way"); await app.kill(); slowCloud(6000); await start(); let box; await until("the mate", () => mate("Ivo"), 30000); for (const t of waits) assert.equal((await asked("Ivo", t)).length, 1, `"${t}" is not there after the restart`); await app.shot("101-after-the-restart"); await app.click("Ivo"); await opened("Ivo"); box = await app.run(`document.querySelector("${BOX}").value`); await clear();
      await signedIn(); for (const t of waits) await until(`"${t}" to be known as taken`, async () => { const [i, ...more] = await asked("Ivo", t); return i && !more.length && !i.sending; }, 60000); for (const t of waits) assert.equal((await sends(ivo)).filter((x) => x === t).length, 1, t); slowCloud(0);
      assert.ok(await cloud(`return s.chat.of("${ivo}").repeats.length`), "it was not tried again"); await says(ivo, "It is here."); await app.sees("It is here."); await idle("Ivo"); await goesBack("Ivo"); await whole("Ivo"); await onScreen(); assert.equal(box, "", "words from long before are in the box again");
    });
    await check("out of reach: with another person signed in this Mac answers, and those words stay on it", async () => {
      await app.click("Ivo"); await opened("Ivo"); await app.run("window.api.signOut()"); await until("the sign-in to be over", async () => (await app.state()).cloud.link === "ended"); await clear(); await standsIn("Ivo"); await ends("Ivo", "Signed out by Ada"); await signIn();
      await cloud(`global.e2eAda = { person: s.person, db: { ...s.db } }; s.person = { ...s.person, id: "user_2", first_name: "Bo", last_name: "Berg", email_addresses: [{ id: "e1", email_address: "bo@example.com" }] }; Object.assign(s.db, { "core/users/main:getUser": { _id: "u2", firstName: "Bo", lastName: "Berg", email: "bo@example.com" }, "mates/index:list": [], "microApps/apps:list": [] })`); await cameBack(); await until("Bo's account", () => app.run(`!!document.querySelector("button[aria-label^='Bo Berg']")`));
      await app.click("Ivo"); await opened("Ivo"); await ends("Ivo", "Only for Bo"); assert.equal(await last("Ivo"), "You said: Only for Bo"); await sleep(1500); assert.ok(!JSON.stringify(await cloud("return s.macs")).includes("Only for Bo"));
      await app.run("window.api.signOut()"); await until("the sign-in to be over", async () => (await app.state()).cloud.link === "ended"); await signIn(); await cloud("s.person = global.e2eAda.person; Object.assign(s.db, global.e2eAda.db)"); await cameBack(); await signedIn(); await until("what Ada said signed out", async () => (await copied(ivo)).some(([, t]) => t === "Signed out by Ada"), 30000);
      await goesBack("Ivo"); await say("Ada again"); await until("it to arrive", async () => (await sends(ivo)).at(-1) === "Ada again"); assert.ok(!JSON.stringify(await cloud("return [s.macs, s.chats]")).includes("Only for Bo"), "another person's words reached Mates"); await says(ivo, "Hello Ada."); await app.sees("Hello Ada."); await idle("Ivo");
    });
    await check("out of reach: a server from before still gets what was said in the message", async () => {
      await cloud("s.keepsMac(false)"); await choose("Claude Code", "Big 5"); await ends("Ivo", "For the old server"); await choose("Mates", "Auto-mate"); await say("Told the old way?"); await until("it to arrive", async () => (await sends(ivo)).at(-1).startsWith("Told the old way?")); const told = (await sends(ivo)).at(-1); assert.ok(told.includes(BACK)); assert.match(told, /Owner: For the old server/); assert.ok(!told.includes("Only for Bo"), "another person's words are in the message"); await says(ivo, "The old way."); await app.sees("The old way."); await idle("Ivo"); assert.ok(!(await app.text()).includes("Earlier in this chat"));
      await cloud("s.keepsMac(true)"); await until("it on the server", async () => (await copied(ivo)).some(([, t]) => t === "For the old server"), 30000); assert.equal((await copied(ivo)).filter(([, t]) => t === "For the old server").length, 1); assert.equal(await cloud(`return s.macs["${ivo}"].find((i) => i.text === "For the old server").known`), true, "it was told in a message, and would be told again"); assert.ok(!JSON.stringify(await cloud("return s.macs")).includes("Only for Bo"));
    });
  },
  // Saved logins: one set of sign-ins for every mate, a login kept when the person says so, and used by the app alone.
  async logins() {
    const USER = "ada@example.test", PW = "Plum-Kettle-4471", PW2 = "Fern-Lantern-9082", ASK = "Save this login for your mates?", SELF = "Signed in with your owner's saved login.";
    const bank = await openDoor({ name: "Test Bank", user: USER, password: PW }), post = await openDoor({ steps: 2, name: "Test Post", user: USER, password: PW });
    const api = (js) => app.run(`window.api.logins.${js}`), saved = () => api("list()");
    /** The page in front, as the main process has it: what the person does there comes as real keys and a real mouse. */
    const VIEW = (host) => `const v = electron.BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.webContents?.getURL().includes(${JSON.stringify(host)})).sort((a, b) => b.getVisible() - a.getVisible())[0]; if (!v) throw new Error("no page at ${host}"); const wc = v.webContents;`;
    const at = (door, js) => app.inMain(`${VIEW(door.host)} return wc.executeJavaScript(${JSON.stringify(js)})`);
    const where = (door, path) => until(`${door.host}${path}`, async () => new URL(await at(door, "location.href")).pathname === path && await at(door, "document.readyState === 'complete'"));
    const goes = async (door, path, lands = path) => { await panel("Computer").catch(() => {}); await app.type("input[aria-label='Web address']", `${door.url}${path}`, { replace: true }); await app.key("Enter"); await where(door, lands); };
    const types = (door, sel, text) => app.inMain(`${VIEW(door.host)} const [x, y] = await wc.executeJavaScript(${JSON.stringify(`(() => { const e = document.querySelector(${JSON.stringify(sel)}), r = e.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; })()`)});
      wc.focus(); for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, x, y, button: "left", clickCount: 1 }); await new Promise((r) => setTimeout(r, 150));
      for (const c of ${JSON.stringify(text)}) { wc.sendInputEvent({ type: "keyDown", keyCode: c }); wc.sendInputEvent({ type: "char", keyCode: c }); wc.sendInputEvent({ type: "keyUp", keyCode: c }); await new Promise((r) => setTimeout(r, 15)); }
      await new Promise((r) => setTimeout(r, 150)); return wc.executeJavaScript(${JSON.stringify(`document.querySelector(${JSON.stringify(sel)})?.value`)});`);
    const presses = (door, name) => app.inMain(`${VIEW(door.host)} const [x, y] = await wc.executeJavaScript(${JSON.stringify(`(() => { const r = [...document.querySelectorAll("button")].find((b) => b.innerText === ${JSON.stringify(name)}).getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; })()`)}); for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });`);
    /** The person signs in by hand, in the browser of the mate in front. */
    const signsIn = async (door, pw = PW, lands = "/home") => {
      await goes(door, "/in");
      assert.equal(await types(door, "#user", USER), USER, "the person's keys did not reach the page");
      if (door === post) { await presses(door, "Next"); await until("the second step", () => at(door, "!!document.querySelector('#pw')")); }
      assert.equal(await types(door, "#pw", pw), pw); await presses(door, "Sign in"); await where(door, lands);
    };
    const asks = async (door) => { await app.sees(ASK, 8000); const said = await app.text(); assert.ok(said.includes(door.host) && said.includes(USER), `the question does not say which login:\n${said.slice(-400)}`); };
    const quiet = async (ms = 2500) => { await sleep(ms); assert.ok(!(await app.text()).includes(ASK), "it asked"); };
    /** A mate's turn that opens a page there: what the mate was given. */
    const opens = async (name, door, path = "/home") => { await atHand(name); const n = await ends(name, `Open ${door.url}${path}`); assert.equal(n, "done", `it stopped to ask: ${n.title}`); return last(name); };
    /** The made-up passwords are in nothing that is kept, shown or told. */
    const nowhere = async (when) => {
      const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.isFile()) files.push(f); } }; walk(dir);
      for (const f of files) { const b = fs.readFileSync(f); for (const pw of [PW, PW2]) assert.ok(!b.includes(pw) && !b.includes(Buffer.from(pw, "utf16le")), `${when}: a password is in ${path.relative(dir, f)}`); }
      const shown = await app.run(`(async () => { const s = await window.api.state(), chats = await Promise.all(s.mates.map((m) => window.api.chat(m.id))); return JSON.stringify([document.documentElement.outerHTML, s, chats, await window.api.logins.list(), await window.api.activity.get().catch(() => null)]); })()`);
      for (const pw of [PW, PW2]) { assert.ok(!shown.includes(pw), `${when}: a password is in the window`); assert.ok(!JSON.stringify(calls()).includes(pw), `${when}: a password went to a mate`); assert.ok(!app.log().includes(pw), `${when}: a password is in the log`); }
    };

    await check("sign-ins a mate had from before are carried over", async () => {
      // The data folder as the app before saved logins left it: a mate, a cookie in its own browser, and no word of shared sign-ins.
      const old = await openDoor({ name: "Test Shop", user: USER, password: PW }), id = (await mate("Follow-up")).id, file = path.join(app.data, "settings.json"); old.in.add("frombefore");
      const settings = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
      assert.equal(await app.quit(), 0);
      try { const { sharedSignIns: _later, ...s } = settings(); fs.writeFileSync(file, JSON.stringify(s)); execFileSync(createRequire(import.meta.url)("electron"), [path.join(import.meta.dirname, "old-cookies.cjs"), app.data, id, old.url, `${old.cookie}=frombefore`], { stdio: "ignore", timeout: 30000 }); } finally { await start(); }
      assert.match(await opens("Follow-up", old), /Welcome back/); assert.deepEqual(old.tries, []);
      assert.equal(settings().sharedSignIns, true); old.close();
    });
    await check("Settings > Logins starts empty", async () => {
      assert.deepEqual(await saved(), []); await settings(); await page("Logins"); await app.sees("No saved logins"); await app.shot("60-logins-empty"); await settings(false);
    });
    await check("the person signs in, the window asks once, and nothing is kept before Save", async () => {
      await atHand("Follow-up"); await signsIn(bank); await asks(bank); await app.shot("61-save-login"); assert.deepEqual(await saved(), []); await nowhere("while it asks");
      await app.click("Save"); await app.gone(ASK); assert.deepEqual(await saved(), [{ site: bank.host, username: USER }]); assert.deepEqual(bank.tries, [true]);
    });
    await check("a second mate is signed in without doing anything", async () => {
      const read = await opens("Bea", bank); assert.match(read, /Welcome back/); assert.ok(!read.includes(SELF), read); assert.deepEqual(bank.tries, [true]);
    });
    await check("the same login is not asked about again", async () => { await atHand("Follow-up"); await goes(bank, "/out", "/in"); await signsIn(bank); await quiet(); assert.deepEqual(await saved(), [{ site: bank.host, username: USER }]); });
    await check("a sign-in in two steps is asked about, and Not now keeps nothing and stays quiet", async () => {
      await signsIn(post); await asks(post); await app.click("Not now"); await app.gone(ASK); assert.deepEqual((await saved()).map((l) => l.site), [bank.host]);
      await goes(post, "/out", "/in"); await signsIn(post); await quiet();
    });
    await check("a restart keeps the sign-ins, though the sites' cookies end with the browser", async () => {
      await restart(); assert.deepEqual(await saved(), [{ site: bank.host, username: USER }]);
      assert.match(await opens("Follow-up", bank), /Welcome back/); assert.match(await opens("Bea", post), /Welcome back/); assert.deepEqual([bank.tries, post.tries], [[true, true], [true, true]]);
    });
    await check("after a restart Not now is over: the two-step login is asked about and saved", async () => {
      await atHand("Follow-up"); await goes(post, "/out", "/in"); await signsIn(post); await asks(post); await app.click("Save"); await app.gone(ASK);
      assert.deepEqual((await saved()).map((l) => l.site).sort(), [bank.host, post.host].sort());
    });
    await check("removing a mate signs nobody out", async () => { await app.run(`window.api.remove(${JSON.stringify((await mate("Bea")).id)})`); await until("Bea to be gone", async () => !(await mate("Bea"))); assert.match(await opens("Follow-up", bank), /Welcome back/); assert.equal(bank.tries.length, 2); });
    await check("the site signs out, and a mate's turn signs in by itself: one step and two", async () => {
      bank.signOut(); post.signOut(); const b = bank.tries.length, p = post.tries.length;
      for (const door of [bank, post]) { const read = await opens("Follow-up", door); assert.match(read, /Welcome back/, read); assert.ok(read.includes(SELF), read); }
      assert.deepEqual([bank.tries.slice(b), post.tries.slice(p)], [[true], [true]]); assert.equal((await app.state()).needs.length, 0); await nowhere("after the app signed in");
    });
    await check("a site that signs out again soon after is signed in to again", async () => {
      post.signOut(); const n = post.tries.length, read = await opens("Follow-up", post); assert.match(read, /Welcome back/, read); assert.deepEqual(post.tries.slice(n), [true]);
    });
    await check("while the person has the browser nothing is filled in", async () => {
      bank.signOut(); const n = bank.tries.length; await atHand("Follow-up"); await goes(bank, "/home", "/in"); await sleep(2500);
      assert.equal(bank.tries.length, n); assert.equal(await at(bank, "document.querySelector('#pw').value"), ""); await signsIn(bank); await quiet(1500);
    });
    await check("a password the site no longer takes is tried once, then the mate hands over", async () => {
      bank.password = PW2; bank.signOut(); const n = bank.tries.length; await atHand("Follow-up");
      const need = await ends("Follow-up", `Sign in at ${bank.url}/in`); assert.equal(need.kind, "takeover", JSON.stringify(need)); assert.deepEqual(bank.tries.slice(n), [false]);
      assert.equal(await at(bank, "document.querySelector('#pw').value"), "", "the password was left in the box"); await app.shot("62-wrong-password-hand-over");
      await sleep(700); await app.click("I'm done"); await idle("Follow-up");
      const read = await opens("Follow-up", bank); assert.ok(!/Welcome back/.test(read) && !read.includes(SELF), read); assert.deepEqual(bank.tries.slice(n), [false], "it tried again");
    });
    await check("the person signs in with the new password: asked again, saved, and the mate gets in again", async () => {
      await signsIn(bank, PW2); await asks(bank); await app.click("Save"); await app.gone(ASK); assert.deepEqual((await saved()).filter((l) => l.site === bank.host), [{ site: bank.host, username: USER }]);
      bank.signOut(); const n = bank.tries.length, read = await opens("Follow-up", bank); assert.match(read, /Welcome back/, read); assert.deepEqual(bank.tries.slice(n), [true]);
    });
    await check("Remove in Settings forgets the login and signs that site out", async () => {
      await settings(); await page("Logins"); await app.sees(bank.host); await app.sees(post.host); await app.sees(USER); await app.shot("63-logins");
      const remove = (door) => app.run(`(() => { document.querySelector("[data-e2e]")?.removeAttribute("data-e2e"); const all = [...document.querySelectorAll("main button, [role=dialog] button, dialog button")].filter((b) => /^Remove/.test(b.ariaLabel || b.innerText.trim())); const b = all.find((b) => (b.ariaLabel || "").includes(${JSON.stringify(door.host)})) || all.find((b) => { let e = b; while (e.parentElement && !e.innerText.includes(${JSON.stringify(door.host)})) e = e.parentElement; return e.querySelectorAll("button").length <= 2 && e.innerText.includes(${JSON.stringify(door.host)}); }); b?.setAttribute("data-e2e", ""); return !!b; })()`);
      assert.ok(await remove(bank), "no Remove beside the bank's login"); await app.clickOn("[data-e2e]"); await app.sees(`Remove and sign out of ${bank.host}?`); await app.shot("64-remove-login"); await app.click("Remove"); await until("it to be gone", async () => !(await saved()).some((l) => l.site === bank.host)); await app.gone(bank.host);
      assert.deepEqual(await saved(), [{ site: post.host, username: USER }]); await settings(false);
      const n = bank.tries.length, read = await opens("Follow-up", bank); assert.ok(!/Welcome back/.test(read) && !read.includes(SELF), `still signed in:\n${read}`); assert.equal(bank.tries.length, n);
      await settings(); await page("Logins"); assert.ok(await remove(post)); await app.clickOn("[data-e2e]"); await app.sees(`Remove and sign out of ${post.host}?`); await app.click("Remove"); await app.sees("No saved logins"); assert.deepEqual(await saved(), []); await settings(false);
    });
    await check("the passwords are in no file, log, chat, tool result or window", async () => { await nowhere("at the end"); assert.ok(calls().some((c) => c.tool === "open" && c.text.includes(SELF)), "no turn was told of a sign-in"); });
    bank.close(); post.close();
  },
  // A mate's own avatar: made by ChatGPT through Codex on this Mac, and by Mates Cloud.
  async avatars() {
    const TOP = "dialog[open]:not(:has(dialog))", WORDS = `${TOP} textarea[aria-label='What it looks like']`, FACE = "dialog[open] button[aria-label=Face]", title = () => app.run(`document.querySelector("${TOP} h2")?.innerText ?? null`);
    const titled = (t) => until(`the window ${t}`, async () => (await title()) === t), closed = () => until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')"));
    const own = async (name) => (await mate(name)).avatar, folders = () => { try { return fs.readdirSync(path.join(app.data, "avatars")).filter((f) => !f.startsWith(".")); } catch { return []; } };
    const maker = async (words) => { await app.clickOn(FACE); await app.click("Generate"); await titled("Avatar"); if (words) await app.type(WORDS, words); }, results = () => until("the results", () => app.run(`!!document.querySelector("${TOP} [aria-pressed=true]")`));
    const by = () => app.run(`document.querySelector("${TOP} button[aria-label^='Made by']")?.ariaLabel ?? null`), images = () => app.run(`[...document.querySelectorAll("${TOP} [role=group] img")].map((i) => i.naturalWidth > 0)`);
    const edit = async () => { await more("Edit"); await titled("Edit"); }, state = (label) => app.run(`!!document.querySelector("${TOP} [role=group][aria-label='${label}'] button")`);
    const drawnBy = (n) => app.run(`[...document.querySelectorAll("section[aria-label=Mates] li")].find((l) => l.innerText.includes(${JSON.stringify(n)})).querySelector("img").src`);

    await check("signed out, ChatGPT makes it from words and a picture, and its states come after Use", async () => {
      await edit(); await maker("Our koala in honey"); assert.equal(await by(), null, "there is a choice of one");
      const png = fs.readFileSync(path.join(import.meta.dirname, "../public/faces/koala.png")).toString("base64");
      await app.run(`(() => { const e = document.querySelector("${TOP} input[type=file]"), d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob("${png}"), (c) => c.charCodeAt(0))], "koala.png", { type: "image/png" })); e.files = d.files; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await until("the picture", () => app.run(`document.querySelector("${TOP} img[alt='Your picture']")?.naturalWidth > 0`)); await app.shot("90-avatar-prompt");
      await app.click("Generate"); await results(); assert.deepEqual(await images(), [true, true, true, true]); await app.shot("91-avatar-results");
      const asked = calls().filter((c) => c.draws); assert.equal(asked.length, 4); for (const c of asked) { assert.match(c.prompt, /Our koala in honey/); assert.equal(c.images.length, 2); assert.ok(c.there); }
      plans({ claude: "ok", codex: "ok", pictures: 2500 }); await app.click("Result 2"); await app.click("Next"); await until("Use", () => app.run(`[...document.querySelectorAll("${TOP} button")].some((b) => b.innerText === "Use" && !b.disabled)`)); await app.shot("92-avatar-states");
      await app.click("Use"); await titled("Edit"); await app.click("Save"); await closed(); const a = await own("Follow-up"); assert.ok(a.standing.startsWith("mates-avatar:")); assert.equal(a.laptop, a.standing, "it waited for all three");
      await until("the other states", async () => { const now = await own("Follow-up"); return now.laptop !== now.standing && now.phone !== now.standing; }); assert.equal(await drawnBy("Follow-up"), a.standing); plans({ claude: "ok", codex: "ok" }); await app.shot("93-avatar-saved");
    });
    await check("it is there after a restart", async () => {
      const was = await own("Follow-up"); await restart(); await until("the mate", () => mate("Follow-up")); assert.deepEqual(await own("Follow-up"), was); await until("its picture", async () => (await drawnBy("Follow-up")) === was.standing);
    });
    await check("Escape closes only the avatar's window, and nothing of what was made stays", async () => {
      const were = folders(); await atHand("Follow-up"); await edit(); await maker("A fox"); await app.click("Generate"); await results(); assert.equal(folders().length, were.length + 1); await app.key("Escape"); await titled("Edit"); await until("its folder to go", () => folders().length === were.length);
      await maker("A fox"); await app.click("Generate"); await results(); await app.click("Next"); await app.click("Use"); await titled("Edit"); await app.key("Escape"); await closed(); await until("its folder to go", () => folders().length === were.length); assert.equal((await own("Follow-up")).id, were[0]);
    });
    await check("a plan at its limit says so, and another state can be made again", async () => {
      plans({ claude: "ok", codex: "ok", pictures: "limit" }); await edit(); await maker("A fox"); await app.click("Generate"); const said = await until("why not", () => app.run(`document.querySelector("${TOP} [role=alert]")?.innerText`)); console.log(`      ${said}`); await app.shot("94-avatar-limit");
      plans({ claude: "ok", codex: "ok" }); await app.click("Generate"); await results(); assert.equal(await app.run(`!!document.querySelector("${TOP} [role=alert]")`), false); await app.click("Next"); await until("the phone", () => state("On a call"));
      plans({ claude: "ok", codex: "ok", pictures: "refuse" }); await app.click("Make On a call again"); await until("why not", () => app.run(`!!document.querySelector("${TOP} [role=alert]")`)); plans({ claude: "ok", codex: "ok" }); await app.click("Make On a call again"); await until("it to be made", async () => (await state("On a call")) && !(await app.run(`!!document.querySelector("${TOP} [role=alert]")`)));
      await app.key("Escape"); await app.key("Escape"); await closed();
    });
    await check("an animal in its place, and back to its own", async () => {
      const was = await own("Follow-up"); await edit(); await app.clickOn(FACE); await app.click("Elephant"); await app.clickOn(FACE); await app.click("Its own"); await app.click("Save"); await closed(); assert.equal((await own("Follow-up")).id, was.id);
      await edit(); await app.clickOn(FACE); await app.click("Elephant"); await app.click("Save"); await closed(); const m = await mate("Follow-up"); assert.deepEqual([m.face, m.avatar], ["elephant", null]); assert.match(await drawnBy("Follow-up"), /faces\/elephant/);
    });
    await check("signed in, Mates Cloud can make it too, for a new mate", async () => {
      await signIn(); await cameBack(); await until("its mates", async () => (await names("cloud")).length > 0); await cloud("s.avatarSlow = true"); await app.click("New mate"); await pick("Scheduler"); await choose("Mates", "Auto-mate", FIELD); await maker("A penguin with a scarf"); await until("a choice", async () => (await by()) === "Made by: ChatGPT");
      await app.clickOn(`${TOP} button[aria-label^='Made by']`); await app.shot("95-avatar-makers"); await app.click("Mates Cloud"); await app.click("Generate"); await results(); assert.deepEqual(await cloud(`return s.called("mates/avatars:start")`), [{ organizationId: "org1", words: "A penguin with a scarf" }]);
      await app.click("Next"); await until("the laptop", () => state("Working")); await app.click("Use"); await titled("New mate"); await app.type(NAME, "Pen", { replace: true }); await app.click("Create"); await opened("Pen"); const a = await own("Pen"); assert.ok(a.standing.startsWith("mates-avatar:")); assert.equal(a.phone, a.standing);
      assert.equal((await cloud(`return s.called("mates/index:create").at(-1)`)).avatarId, a.id); await cloud(`s.avatarPhone(${JSON.stringify(a.id)})`); await until("the phone", async () => { const now = await own("Pen"); return now.phone !== now.standing; }); await app.shot("96-avatar-cloud");
    });
    await check("without credits it says so, with the way to billing", async () => {
      await cloud(`s.avatarNo = "Out of credits. Credits are managed under Settings > Billing."; s.set("mates/index:spendStanding", { canSpend: false, blockedReason: "Out of credits", available: 0 })`); await until("no credits", async () => !!(await app.state()).cloud.account.blocked);
      await edit(); await maker("A fox"); if ((await by()) !== "Made by: Mates Cloud") { await app.clickOn(`${TOP} button[aria-label^='Made by']`); await app.click("Mates Cloud"); } await app.click("Generate"); await until("the way to billing", () => app.run(`[...document.querySelectorAll("${TOP} [role=alert] button")].some((b) => b.innerText === "Open billing")`)); await app.shot("97-avatar-no-credits"); await app.key("Escape"); await app.key("Escape"); await closed();
    });
  },
  async apps() {
    const row = async () => { const all = (await app.state()).apps; assert.equal(all.filter((a) => a.id === id).length, 1, "it is not one row"); return all.find((a) => a.id === id); }, items = () => app.run(`window.api.apps.chat("${id}")`), said = async () => (await items()).filter((i) => i.kind !== "step").map((i) => `${i.kind}: ${i.text}`);
    const rests = (where) => until(`it to rest in ${where}`, async () => { const r = await row(); return r.where === where && !r.doing; }), its = () => cloud(`const a = [...s.local.apps.values()].find((x) => x.clientId === "${id}"); return !a ? null : { id: a.id, head: a.head, releases: a.releases.map((r) => r.commit) }`), there = () => cloud(`const a = [...s.local.apps.values()].find((x) => x.clientId === "${id}"); return s.chat.of("s-" + a.id).sends.map((x) => x.body)`);
    const git = (...a) => execFileSync("/usr/bin/git", a, { cwd: path.join(dir, "data", "apps", "code", id, "code"), encoding: "utf8" }).trim(), page = () => app.inPage("127.0.0.1", "document.querySelector('main').innerText.trim()"), shows = (words) => until(`the page "${words}"`, async () => (await page().catch(() => "")) === words);
    /** Where it may be, picked in Manage: what it runs on does not move it. */
    const hosts = async (where) => { await app.click("Manage"); await app.clickOn(HOST); await app.click(where); await until(`the host ${where}`, async () => (await host()).startsWith(where)); await app.key("Escape"); await until("the window to close", () => app.run("!document.querySelector('dialog[open]')")); };
    let id;
    await check("* a new app, signed out: its tools come once, and it is built and shown on this Mac", async () => {
      await add("New app"); await app.type("dialog[open] textarea", "A guest list"); await app.shot("98-app-here-new"); await app.click("Create"); await until("the dialog to close", () => app.run("!document.querySelector('dialog[open]')")); await app.sees("Tools for building apps");
      ({ id } = (await app.state()).apps[0]); assert.equal((await said()).at(-1), "user: A guest list"); assert.equal(calls().filter((c) => c.run && /finish/.test(c.system)).length, 0); await app.shot("99-app-here-tools"); await app.click("Download"); await app.sees("Downloading");
      await rests("mac"); await app.sees("Built: A guest list"); await shows("A guest list"); await app.shot("100-app-here"); assert.deepEqual(await cloud("return s.asked.length"), 0, "something was asked of Mates");
      assert.equal(await app.run("document.querySelector('aside [aria-label=\"Page of the preview\"]').value.replace(/\\d+$/, '')"), "localhost:");
    });
    await check("* a change is a version, the page shows it, and its folder opens", async () => {
      await say("Make it green"); await until("the change", async () => (await said()).at(-1) === "mate: Built: Make it green"); await rests("mac"); await app.click("Reload"); await shows("Make it green");
      assert.match(git("log", "--format=%s"), /^Make it green\nA guest list\n/); await app.clickOn("main button[title='Open its folder']"); await until("the folder", async () => (await app.inMain("return global.e2eOpened"))?.endsWith(`${id}/code`));
    });
    await check("* signed in, Publish gives it its place in Mates and puts live what is here", async () => {
      await signIn(); await cameBack(); await signedIn(); await until("its apps", async () => (await app.state()).apps.length > 1); assert.equal(await its(), null); await shows("Make it green"); // the preview of this Mac stayed
      await app.click("Publish"); await until("it to be live", async () => (await row()).status === "live"); assert.deepEqual((await its()).releases, [git("rev-parse", "HEAD")]); await liveIs("Live v1"); await app.shot("101-app-here-live"); assert.equal(await cloud("return s.local.apps.size"), 1);
    });
    await check("* to the cloud in the middle of a turn: the turn ends here, and what is written meanwhile is read there", async () => {
      await say("Slowly add a total"); await app.sees("This takes a moment."); await hosts("Mates Cloud"); assert.deepEqual([(await row()).where, (await row()).status], ["mac", "building"]); await say("And a filter"); assert.deepEqual(await there(), []); await app.shot("102-app-moving");
      await until("it in the cloud", async () => (await row()).where === "cloud"); await until("the message there", async () => (await there()).length === 1); const [first] = await there(); assert.ok(first.startsWith("And a filter")); assert.match(first, /Slowly add a total/); assert.equal((await its()).head, git("rev-parse", "HEAD")); assert.match(git("log", "-1", "--format=%s"), /^Slowly add a total/);
      await cloud(`const a = s.local.apps.values().next().value, c = "s-" + a.id, sub = s.chat.of(c).sends[0].submissionId; s.chat.answer(c, sub, "A filter is there."); s.chat.end(c, sub)`); await app.sees("A filter is there."); await rests("cloud"); await app.shot("103-app-in-cloud");
    });
    await check("* and back: one chat, and the builder here knows what was said there", async () => {
      await hosts("Dynamic"); assert.equal((await row()).where, "cloud"); await choose("Claude Code", "Big 5"); await rests("mac"); await shows("Slowly add a total"); await say("Make it blue"); await until("the answer", async () => (await said()).at(-1) === "mate: Built: Make it blue"); await rests("mac"); assert.match(calls().filter((c) => c.run).at(-1).prompt, /A filter is there\./);
      const all = ["user: A guest list", "mate: Built: A guest list", "user: Make it green", "mate: Built: Make it green", "user: Slowly add a total", "mate: This takes a moment.", "mate: Built: Slowly add a total", "note: Now on Mates", "user: And a filter", "mate: A filter is there.", "note: Now on Claude Code", "user: Make it blue", "mate: Built: Make it blue"];
      assert.deepEqual(await said(), all); const ids = await app.run(`[...document.querySelectorAll("main [data-item]")].map((e) => e.dataset.item)`); assert.equal(new Set(ids).size, ids.length, "something is drawn twice"); await until("the save", async () => (await its()).head === git("rev-parse", "HEAD")); await app.shot("104-app-back");
    });
    await check("its versions are in Manage, and one can be brought back", async () => {
      await app.click("Manage"); await app.click("Versions"); await app.sees("Make it blue"); await app.shot("105-app-versions"); await app.clickOn("dialog[open] [aria-label='Restore Make it green']"); await app.click("Restore"); await until("the way back", () => git("show", "HEAD:src/app/page.tsx") === "<h1>Make it green</h1>"); await app.key("Escape"); await until("the window to close", () => app.run("!document.querySelector('dialog[open]')"));
    });
    await check("it is all there after a restart", async () => { // the server of this test forgot it: it is a new one with each start
      const were = await said(); await restart(); await until("the app", async () => (await app.state()).apps.some((a) => a.id === id)); assert.equal((await row()).where, "mac"); assert.deepEqual((await said()).slice(0, 5), were.slice(0, 5)); assert.equal(git("show", "HEAD:src/app/page.tsx"), "<h1>Make it green</h1>");
    });
  },
};


try {
  await BEGIN(); await PARTS[part]();
  await check("* nothing went wrong in the window's console", async () => assert.deepEqual(app.errors(), []));
} finally {
  await app.quit().catch(() => app.kill()); site.close();
  const failed = results.filter(([ok]) => !ok).length; console.log(`\n${results.length - failed} passed, ${failed} failed. Data and log: ${dir}`); process.exit(failed ? 1 : 0);
}
