import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUsage } from "../apps/desktop/electron/usage.cjs";

const MIN = 60_000;
let made = null;
afterEach(async () => { await made?.usage.close(); made = null; });
const settle = () => new Promise((r) => setTimeout(r, 5));
const until = async (check) => { for (const end = Date.now() + 5000; !check();) { if (Date.now() > end) throw new Error("waited too long"); await settle(); } };

/** Programs that answer when the test says so. */
function make({ status = { claude: { ok: true }, codex: { ok: true } }, ...more } = {}) {
  const it = { t: 1_000_000_000, status, heard: [], asked: [], running: 0, most: 0, answers: { claude: { plan: "Max", windows: [{ label: "5h", used: 12 }, { label: "Weekly", used: 34 }] }, codex: { windows: [] } } };
  const program = (id) => ({
    async limits(signal) {
      it.asked.push(id); it.most = Math.max(it.most, ++it.running);
      try {
        await settle();
        if (it.answers[id] === "hangs") await new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("No answer."))));
        if (it.answers[id] instanceof Error) throw it.answers[id];
        return it.answers[id];
      } finally { it.running--; }
    },
  });
  it.usage = createUsage({ agents: { claude: program("claude"), codex: program("codex"), grok: program("grok") }, status: () => it.status, on: (rows) => it.heard.push(rows), now: () => it.t, ...more });
  return (made = it);
}

test("a row for each plan that is signed in, with the window closest to its limit", async () => {
  const it = make();
  expect(await it.usage.refresh()).toEqual([
    { id: "claude", name: "Claude", plan: "Max", windows: [{ label: "5h", used: 12 }, { label: "Weekly", used: 34 }], main: 1, at: it.t },
    { id: "codex", name: "ChatGPT", windows: [], at: it.t },
  ]);
  it.status = { claude: { ok: true }, codex: { ok: false } };
  expect((await it.usage.get()).map((r) => r.id)).toEqual(["claude"]);
  it.status = null;
  expect(await it.usage.get()).toEqual([]);
});

test("one program at a time, and asking again while it is read reads it once", async () => {
  const it = make();
  await Promise.all([it.usage.refresh(), it.usage.refresh(), it.usage.get()]);
  expect(it.asked).toEqual(["claude", "codex"]);
  expect(it.most).toBe(1);
  await it.usage.refresh();
  expect(it.asked.length).toBe(4);
});

test("get answers at once, and reads only what is old", async () => {
  const it = make();
  expect((await it.usage.get())[0]).toEqual({ id: "claude", name: "Claude", windows: [] });
  await it.usage.refresh();
  const had = it.asked.length;
  await it.usage.get(); await settle();
  expect(it.asked.length).toBe(had);
  it.t += 11 * MIN;
  await it.usage.get(); await it.usage.refresh();
  expect(it.asked.length).toBe(had + 2);
});

test("a reading that fails or takes too long keeps the old numbers and says so", async () => {
  const it = make({ limit: 20 });
  await it.usage.refresh();
  const at = it.t;
  it.t += MIN; it.answers.claude = "hangs"; it.answers.codex = new Error("Codex did not answer.");
  const [claude, codex] = await it.usage.refresh();
  expect(claude).toMatchObject({ at, main: 1, error: "No answer." });
  expect(codex).toMatchObject({ at, error: "Codex did not answer." });
  it.answers.claude = { windows: [{ label: "5h", used: 1 }] };
  expect((await it.usage.refresh())[0].error).toBeUndefined();
});

test("turns that end together are one reading", async () => {
  const it = make({ soon: 10 });
  for (let i = 0; i < 5; i++) it.usage.spent("claude");
  await until(() => it.asked.length && !it.running);
  await new Promise((r) => setTimeout(r, 15));
  expect(it.asked).toEqual(["claude"]);
});

test("news of a turn changes its window, never back within the same one", async () => {
  const it = make(), reset = it.t + 60 * MIN, used = async () => (await it.usage.get())[0].windows.map((w) => w.used);
  it.answers.claude = { plan: "Max", windows: [{ label: "5h", used: 12, resetsAt: reset }, { label: "Weekly", used: 34 }] };
  await it.usage.refresh();
  it.usage.heard("claude", { windows: [{ label: "5h", used: 60, resetsAt: reset }] });
  expect(it.heard.at(-1)[0]).toMatchObject({ plan: "Max", main: 0 });
  it.usage.heard("claude", { windows: [{ label: "5h", used: 40, resetsAt: reset }] });
  expect(await used()).toEqual([60, 34]);
  it.usage.heard("claude", { windows: [{ label: "5h", used: 2, resetsAt: reset + 300 * MIN }] });
  expect(await used()).toEqual([2, 34]);
});

test("numbers do not outlive a sign-out, and are read when somebody signs in", async () => {
  const it = make();
  await it.usage.refresh();
  it.status = { claude: { ok: false }, codex: { ok: true } };
  it.usage.signedIn();
  it.answers.claude = { windows: [{ label: "5h", used: 5 }] };
  it.status = { claude: { ok: true }, codex: { ok: true } };
  it.usage.signedIn();
  expect(it.heard.at(-1)[0].windows).toEqual([]);
  await settle(); await settle(); await settle();
  expect(it.asked).toEqual(["claude", "codex", "claude"]);
  expect(it.heard.at(-1)[0].windows).toEqual([{ label: "5h", used: 5 }]);
});

test("closing ends what is being read and starts nothing more", async () => {
  const it = make();
  it.answers.claude = "hangs";
  void it.usage.refresh();
  await settle(); await settle();
  await it.usage.close();
  await it.usage.refresh();
  expect(it.asked).toEqual(["claude"]);
  expect(it.running).toBe(0);
});

test("Grok says what to do first instead of a number, and is read again once that is done", async () => {
  const it = make({ status: { claude: { ok: false }, codex: { ok: false }, grok: { ok: false, setup: "install" } } });
  expect(await it.usage.refresh()).toEqual([{ id: "grok", name: "Grok", windows: [], setup: "install" }]);
  expect(it.asked).toEqual([]);
  it.status = { ...it.status, grok: { ok: true } };
  it.answers.grok = { plan: "Super", windows: [{ label: "Weekly", used: 58, resetsAt: 9 }] };
  const row = { id: "grok", name: "Grok", plan: "Super", windows: [{ label: "Weekly", used: 58, resetsAt: 9 }], main: 0, at: it.t };
  expect(await it.usage.refresh()).toEqual([row]);
  it.answers.grok = Object.assign(new Error("Grok is not signed in."), { setup: "signIn" });
  expect(await it.usage.refresh()).toEqual([{ id: "grok", name: "Grok", windows: [], setup: "signIn" }]); // the numbers of who was signed in are gone
  expect(it.usage.full("grok")).toBe(false);
  it.answers.grok = { plan: "Super", windows: row.windows };
  it.usage.signedIn();
  await settle(); await settle(); await settle();
  expect(await it.usage.get()).toEqual([row]);
});

test("Grok has longer to answer than the others", async () => {
  const it = make({ status: { claude: { ok: true }, codex: { ok: false }, grok: { ok: true } }, limit: 20, slow: { grok: 150 } });
  it.answers.claude = "hangs"; it.answers.grok = "hangs";
  const read = it.usage.refresh();
  await until(() => it.asked.at(-1) === "grok");
  const began = performance.now();
  await read;
  expect(performance.now() - began).toBeGreaterThan(100);
});

test("a first answer of Grok's that comes too late is asked for once more, and is no error until then", async () => {
  const it = make({ status: { claude: { ok: false }, codex: { ok: false }, grok: { ok: true } }, slow: { grok: 20 }, again: 60 }), row = { id: "grok", name: "Grok", windows: [] };
  it.answers.grok = "hangs";
  expect(await it.usage.refresh()).toEqual([row]);
  expect(await it.usage.get()).toEqual([row]); // looking at it does not hurry it
  await settle();
  expect(it.asked).toEqual(["grok"]);
  it.answers.grok = { plan: "Pro", windows: [{ label: "Monthly", used: 0 }] };
  await until(() => it.heard.at(-1)?.[0]?.at);
  expect(it.asked).toEqual(["grok", "grok"]);
  expect(it.heard.flat().some((r) => r.error)).toBe(false);
});

test("late twice is an error, and the numbers there were stay beside a later one", async () => {
  const it = make({ status: { claude: { ok: false }, codex: { ok: false }, grok: { ok: true } }, slow: { grok: 20 }, again: 20 });
  it.answers.grok = "hangs";
  await it.usage.refresh();
  await until(() => it.heard.at(-1)?.[0]?.error);
  expect(it.asked).toEqual(["grok", "grok"]);
  it.answers.grok = { windows: [{ label: "Monthly", used: 4 }] };
  await it.usage.refresh();
  it.answers.grok = "hangs";
  expect((await it.usage.refresh())[0]).toMatchObject({ windows: [{ label: "Monthly", used: 4 }], error: "No answer." });
  await new Promise((r) => setTimeout(r, 30));
  expect(it.asked).toHaveLength(4);
});

test("signed out while it waits to be asked again, Grok is not", async () => {
  const it = make({ status: { claude: { ok: false }, codex: { ok: false }, grok: { ok: true } }, slow: { grok: 10 }, again: 30 });
  it.answers.grok = "hangs";
  await it.usage.refresh();
  it.status = { ...it.status, grok: { ok: false, setup: "signIn" } };
  it.usage.signedIn();
  await new Promise((r) => setTimeout(r, 40));
  expect(it.asked).toEqual(["grok"]);
});

describe("xAI's own program", () => {
  let root, all;
  // One file for every folder: a Mac looks a new program over before it runs it for the first time.
  beforeAll(() => {
    all = fs.mkdtempSync(path.join(os.tmpdir(), "mates-grok-"));
    fs.writeFileSync(path.join(all, "agent-host"), `#!/bin/sh\necho "$(basename "$0") $* $XAI_API_KEY" >> "$HOME/calls"\nif [ "$1" = --help ]; then cat "$HOME/help"; else cat "$HOME/answer"; cat "$HOME/err" >&2; exit "$(cat "$HOME/code")"; fi\n`, { mode: 0o755 });
  });
  afterAll(() => fs.rmSync(all, { recursive: true, force: true }));
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-grok-")); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const HELP = "Usage: grok [OPTIONS]\n\nCommands:\n  login  Sign in\n  usage  Show usage\n";
  /** In a process of its own, on a stand-in: a test must never start the real one, which has the person's account. */
  async function grok(call, { answer = "", err = "", code = 0, help = HELP, signedIn = true, here = true, then = "", at = root } = {}) {
    const real = path.join(at, "agent-host"), bin = path.join(at, "grok");
    for (const [name, text] of Object.entries({ answer, err, code, help })) fs.writeFileSync(path.join(at, name), String(text));
    if (!fs.existsSync(real)) fs.linkSync(path.join(all, "agent-host"), real);
    if (!fs.existsSync(bin)) fs.symlinkSync(real, bin);
    if (signedIn) fs.writeFileSync(path.join(at, "auth.json"), "not to be read");
    const dir = path.resolve(import.meta.dir, "../apps/desktop/electron/agents");
    const p = Bun.spawn([process.execPath, "-e", `require(${JSON.stringify(path.join(dir, "find.cjs"))}).find = async (_n, o) => (${here} ? (o?.link ? ${JSON.stringify(bin)} : ${JSON.stringify(real)}) : null);
      const grok = require(${JSON.stringify(path.join(dir, "grok.cjs"))}); grok.${call}()${then}.then((r) => console.log(JSON.stringify(r)), (e) => console.log(JSON.stringify({ error: e.message, setup: e.setup })));`], { env: { ...process.env, HOME: at, GROK_HOME: at, XAI_API_KEY: "sample" }, stdout: "pipe", stderr: "inherit" });
    return JSON.parse(await new Response(p.stdout).text());
  }
  const calls = () => fs.readFileSync(path.join(root, "calls"), "utf8").split("\n").map((l) => l.trim()).filter(Boolean);

  test("is there or not, signed in or not, without being started", async () => {
    expect(await grok("status", { here: false, signedIn: false })).toEqual({ ok: false, setup: "install" });
    expect(await grok("status", { signedIn: false })).toEqual({ ok: false, setup: "signIn" });
    expect(await grok("status")).toEqual({ ok: true });
    expect(fs.existsSync(path.join(root, "calls"))).toBe(false);
  });
  test("says the share and the reset, by its own name and without a key", async () => {
    const answer = JSON.stringify({ status: "ok", plan: "Super", period: "weekly", usedPercent: 58.31, resetsAt: "2026-12-31T00:00:00Z", partialFailure: null });
    expect(await grok("limits", { answer })).toEqual({ plan: "Super", windows: [{ label: "Weekly", used: 58.31, resetsAt: Date.UTC(2026, 11, 31) }] });
    expect(calls()).toEqual(["grok --help", "grok usage --json"]);
    expect(await grok("limits", { answer: '{"status":"ok","period":"monthly","usedPercent":0}' })).toEqual({ windows: [{ label: "Monthly", used: 0 }] });
  });
  test("what is missing is named, and nothing is made up", async () => {
    // Each with a folder of its own, so that they can go at once.
    const [gone, signedOut, elsewhere, old, ...nothing] = await Promise.all([
      { here: false }, { code: 1, err: "Run 'grok login' to authenticate." }, { answer: '{"status":"modelEndpoint"}' }, { code: 2, err: "error: unexpected argument '--json' found" },
      ...["", "{", '{"status":"ok"}', '{"status":"ok","usedPercent":5,"partialFailure":"stale"}'].map((answer) => ({ answer })),
    ].map((o) => grok("limits", { ...o, at: fs.mkdtempSync(path.join(root, "one-")) })));
    expect(gone.setup).toBe("install");
    expect(signedOut.setup).toBe("signIn");
    expect(elsewhere.setup).toBe("signIn");
    expect(old.setup).toBe("update");
    for (const none of nothing) expect(none).toEqual({ error: "Grok did not answer. Try again in a minute." });
  });
  test("its help is asked for once, and again when the program is another file", async () => {
    const newer = `require("node:fs").utimesSync(${JSON.stringify(path.join(root, "agent-host"))}, 1, 1)`;
    await grok("limits", { answer: '{"status":"ok","usedPercent":5}', then: `.then(() => grok.limits()).then(() => { ${newer}; return grok.limits(); })` });
    expect(calls()).toEqual(["grok --help", "grok usage --json", "grok usage --json", "grok --help", "grok usage --json"]);
  });
  test("another program of that name is asked nothing but its help", async () => {
    expect((await grok("limits", { help: "Usage: grok [message...]" })).setup).toBe("update");
    expect(calls()).toEqual(["grok --help"]);
  });
});
