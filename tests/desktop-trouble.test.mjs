import { afterAll, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLog, describe as told, LONGEST, plain } from "../apps/desktop/electron/log.cjs";
import { createTrouble, helpMenu, issueUrl } from "../apps/desktop/electron/trouble.cjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-trouble-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
let files = 0;
const fresh = () => path.join(dir, `${++files}.log`);
const settle = () => new Promise((r) => setTimeout(r, 5));

test("a printed failure is kept with its code and none of the error's words", () => {
  expect(plain("[mates] the update could not be fetched: getaddrinfo ENOTFOUND downloads.example")).toBe("the update could not be fetched (ENOTFOUND)");
  expect(plain("[apps] a cover was not kept: HTTP 503 for Ada's bakery")).toBe("apps: a cover was not kept (503)");
  expect(plain("[mates] Claude stopped unexpectedly (1):\nEMAIL ada@example.com sk-ant-api03-secret said: pay the invoice")).toBe("Claude stopped unexpectedly (1)");
  expect(plain("[mates] Codex stopped unexpectedly (spawn /Users/ada/bin/codex ENOENT)")).toBe("Codex stopped unexpectedly (spawn … ENOENT)");
  expect(plain("Convex: token eyJhbGciOi")).toBeNull();
});

test("an unexpected error says what kind it is and where from, and quotes nobody", () => {
  const stack = "Error: Dana owes $1,280\n    at read (/Users/ada/Mates.app/Contents/Resources/app.asar/electron/store.cjs:12:3)\n    at /Users/ada/x/engine.cjs:40:9";
  expect(told({ name: "Error", message: "Dana owes $1,280", stack })).toBe("Error at store.cjs:12:3 < engine.cjs:40:9");
  expect(told({ name: "TypeError", message: "Cannot read properties of undefined (reading 'mates')", stack: "" })).toBe(`TypeError "Cannot read properties of undefined (reading 'mates')"`);
  expect(told(Object.assign(new Error("ENOENT: no such file, open '/Users/ada/tax.pdf'"), { code: "ENOENT", stack: "" }))).toBe("Error (ENOENT)");
  expect(told({ name: "SyntaxError", message: 'Unexpected token "Dear Dana" is not JSON' })).toBe("SyntaxError");
  expect(told({ name: "my password is x", message: "hunter2" })).toBe("Error");
  expect(told("the words of a chat")).toBe("Error");
  expect(told(undefined)).toBe("Error");
});

test("the log hears the app's own lines once, still prints them, and gives whole lines of its end", () => {
  const printed = [], at = { error: (...a) => printed.push(a) }, file = fresh(), log = createLog(file, () => new Date(0), at.error);
  log.hear(at);
  at.error("[mates] a thing failed: why"); at.error("a library's line", { token: "x" }); log("said by hand");
  expect(printed).toEqual([["[mates] a thing failed: why"], ["a library's line", { token: "x" }], ["[mates] said by hand"]]);
  expect(log.read()).toBe("1970-01-01T00:00:00.000Z a thing failed\n1970-01-01T00:00:00.000Z said by hand\n");
  for (let i = 0; i < 1500; i++) log(`line ${i} ${"x".repeat(40)}`);
  const end = log.read();
  expect(end.length).toBeLessThanOrEqual(LONGEST);
  expect(end).toMatch(/^1970/);
  expect(end).toContain("line 1499 ");
});

function world({ repository = "", place = null } = {}) {
  const opened = [], lines = [], asks = [], boxes = [], time = { now: 0 };
  const log = Object.assign((l) => lines.push(l), { read: () => lines.map((l) => `${l}\n`).join("") });
  const dialog = { showMessageBox: async (_w, o) => { boxes.push(o); return { response: 0 }; }, showSaveDialog: async () => ({ canceled: !place, filePath: place }) };
  const trouble = createTrouble({ log, window: () => null, dialog, version: "Mates 1, macOS 26", ask: () => asks.push(1), repository, openLink: (url) => opened.push(url), now: () => time.now });
  return { trouble, opened, lines, asks, boxes, time };
}

test("an issue is filled in with what was written and the version, never the log", async () => {
  const { trouble: { calls }, lines, opened } = world({ repository: "https://github.com/a/b/" });
  lines.push("a line of the log");
  expect(calls.get()).toEqual({ log: "a line of the log\n", canOpen: true });
  expect(opened).toEqual([]);
  await calls.open(" It froze & died\nThen I quit ");
  const url = new URL(opened[0]);
  expect(url.origin + url.pathname).toBe("https://github.com/a/b/issues/new");
  expect(Object.fromEntries(url.searchParams)).toEqual({ title: "It froze & died", body: "It froze & died\nThen I quit\n\nMates 1, macOS 26" });
  await expect(calls.open("  ")).rejects.toThrow("Write what happened.");
  await expect(calls.open("\u00e9".repeat(4000))).rejects.toThrow("too long");
  expect(opened).toHaveLength(1);
  expect(new URL(issueUrl("https://github.com/a/b", "x".repeat(200), "v")).searchParams.get("title")).toBe(`${"x".repeat(79)}\u2026`);
});

test("while there is no repository a report is only saved, where its owner says", async () => {
  const place = path.join(dir, "report.txt"), { trouble: { calls }, lines, opened } = world({ place });
  lines.push("a line");
  expect(calls.get().canOpen).toBe(false);
  await expect(calls.open("x")).rejects.toThrow();
  expect(opened).toEqual([]);
  expect(await calls.save("It froze")).toBe(true);
  expect(fs.readFileSync(place, "utf8")).toBe("Mates 1, macOS 26\n\nIt froze\n\na line\n");
  expect(await world().trouble.calls.save("x")).toBe(false);
});

test("a window that died is loaded anew twice, then its owner is asked", async () => {
  const { trouble, boxes, time, lines } = world(), page = Object.assign(new EventEmitter(), { loads: 0, reload() { this.loads++; } });
  trouble.guard({ webContents: page, isDestroyed: () => false });
  const die = async () => { page.emit("render-process-gone", {}, { reason: "crashed", exitCode: 5 }); await settle(); };
  await die(); await die();
  expect([page.loads, boxes.length]).toEqual([2, 0]);
  await die();
  expect([page.loads, boxes.length]).toEqual([3, 1]);
  time.now = 120_000; await die();
  expect([page.loads, boxes.length]).toEqual([4, 1]);
  expect(lines[0]).toBe("the window ended: crashed (5)");
});

test("the menu's report waits for a page that listens, and the same error is one line a minute", () => {
  const { trouble, asks, lines, time } = world(), page = new EventEmitter();
  trouble.guard({ webContents: page, isDestroyed: () => false });
  trouble.report(); expect(asks.length).toBe(0);
  trouble.calls.ready(); expect(asks.length).toBe(1);
  trouble.report(); expect(asks.length).toBe(2);
  page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  trouble.report(); expect(asks.length).toBe(2);
  const e = { name: "TypeError", message: "x is not a function" };
  trouble.calls.tell(e); trouble.calls.tell(e); expect(lines.length).toBe(1);
  time.now = 61_000; trouble.calls.tell(e); expect(lines.length).toBe(2);
  expect(helpMenu([{ label: "What's New" }], () => {}).submenu.map((i) => i.label)).toEqual(["What's New", "Report a Problem…"]);
});
