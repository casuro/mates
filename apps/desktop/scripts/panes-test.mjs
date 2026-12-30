// node scripts/panes-test.mjs
// Several mates' live pages on the screen at once, in the real app on data of its own (as e2e/run.mjs does).
// Build first (bun run build), or point E2E_DIST at one built elsewhere. E2E_SHOTS=folder keeps pictures.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openApp } from "../e2e/app.mjs";
import { sleep, until } from "../e2e/cdp.mjs";
import { openSite } from "../e2e/site.mjs";

const shots = process.env.E2E_SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-panes-")), site = await openSite();
fs.writeFileSync(path.join(dir, "plans.json"), JSON.stringify({ claude: "ok", codex: "ok" }));
const app = await openApp({ dir, shots });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { app.kill(); process.exit(1); });

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message.split("\n").slice(0, 14).join("\n      ")}`); }
}
/** A picture is only for looking at: the system sometimes cannot take one of a window just moved. */
const shot = (name) => app.shot(name).catch((e) => console.log(`      no picture of ${name}: ${e.message.split("\n")[0]}`));
const show = (id, rect) => app.run(`window.api.browser.show(${JSON.stringify(id)}, ${JSON.stringify(rect)})`);
const seen = async () => Object.fromEntries((await app.native()).filter((v) => v.visible && v.url?.startsWith(site.url)).map(({ url, x, y, width, height }) => [new URL(url).pathname, { x, y, width, height }]));

try {
  const PAGES = ["/mail", "/quote", "/login", "/inbox"], ids = [];
  await check("four mates, each with a page of its own", async () => {
    for (const [i, name] of ["Mila", "Otto", "Pip", "June"].entries()) {
      ids[i] = await app.run(`window.api.create({ name: "${name}", job: "Help", face: "koala", home: "mac", agent: "claude" })`);
      await app.run(`window.api.browser.go("${ids[i]}", "${site.url}${PAGES[i]}")`);
    }
    await until("the pages", async () => { const all = (await app.native()).map((v) => v.url); return PAGES.every((p) => all.includes(site.url + p)); });
  });
  await sleep(500);
  const at = (i) => ({ x: 300 + (i % 2) * 400, y: 60 + Math.floor(i / 2) * 300, width: 396, height: 280 });
  await check("all four show at once, each in its own place", async () => {
    for (const i of [0, 1, 2, 3]) await show(ids[i], at(i));
    await shot("engine-four");
    assert.deepEqual(await seen(), Object.fromEntries(PAGES.map((p, i) => [p, at(i)])));
  });
  await check("moving one leaves the others where they are", async () => {
    await show(ids[0], { ...at(0), width: 300 });
    assert.deepEqual(await seen(), Object.fromEntries(PAGES.map((p, i) => [p, i ? at(i) : { ...at(0), width: 300 }])));
  });
  await check("hiding one leaves the others", async () => {
    await show(ids[1], null);
    assert.deepEqual(Object.keys(await seen()).sort(), ["/inbox", "/login", "/mail"]);
  });
  await check("each page is as wide as its place", async () => {
    await show(ids[1], at(1));
    for (const i of [1, 2, 3]) assert.equal(await app.inPage(PAGES[i], "innerWidth"), at(i).width);
  });
  for (const id of ids) await show(id, null);
  await check("all hidden again", async () => assert.deepEqual(await seen(), {}));

  // The same through the panel at the right.
  const label = (l) => `aside[aria-label="Side panel"] [aria-label="${l}"]`;
  const over = async () => app.run(`(() => { const r = document.querySelector('section[aria-label=Computer] [role=group]').getBoundingClientRect(), x = Math.round(r.left), y = Math.round(r.top); return { x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y }; })()`);
  const fits = async (page) => { await sleep(500); assert.deepEqual(await seen(), { [page]: await over() }); };
  await app.size(1439, 785);
  await check("the panel's Computer holds the page of the mate in front", async () => {
    await app.click("Mila"); await app.clickOn(label("Computer")); await fits("/mail"); await shot("panel-computer");
    await app.click("Otto"); await fits("/quote");
  });
  await check("the page follows the panel's edge and the window", async () => {
    const was = await over();
    await app.run(`document.querySelector('[aria-label="Side panel width"]').focus()`);
    for (let i = 0; i < 5; i++) await app.key("ArrowLeft");
    await fits("/quote"); assert.equal((await over()).width, was.width + 60);
    await app.size(1300, 700); await fits("/quote");
  });
  await check("full screen: the page fills the window, and comes back", async () => {
    const was = await over();
    await app.clickOn(label("Open full screen")); await fits("/quote"); await shot("panel-computer-full"); assert.ok((await over()).width > 1200);
    await app.clickOn(label("Exit full screen")); await fits("/quote"); assert.deepEqual(await over(), was);
  });
  await check("the page steps aside for a dialog, and for the other tabs", async () => {
    await app.key("k", 4); await sleep(500); assert.deepEqual(await seen(), {});
    await app.key("Escape"); await fits("/quote");
    for (const tab of ["Home", "Routines"]) { await app.clickOn(label(tab)); await sleep(500); assert.deepEqual(await seen(), {}, tab); await shot(`panel-${tab.toLowerCase()}`); }
    await app.clickOn(label("Computer")); await fits("/quote");
    await app.clickOn(label("Hide the side panel")); await sleep(500); assert.deepEqual(await seen(), {});
  });
} finally {
  await app.kill(); site.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all fine");
process.exit(failed ? 1 : 0);
