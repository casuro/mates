import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url), electron = path.resolve(import.meta.dir, "../apps/desktop/electron");
const { createBuilder } = require(path.join(electron, "local-apps/builder.cjs")), { createFiles } = require(path.join(electron, "local-apps/files.cjs"));
const { trouble } = require(path.join(electron, "local-apps/trouble.cjs"));
const { createCloudAgent } = require(path.join(electron, "local-apps/cloud-agent.cjs"));
const { createDoor } = require(path.join(electron, "tools.cjs"));

let root, built;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-builder-")); built = []; });
afterEach(async () => { for (const b of built) await b.close(); fs.rmSync(root, { recursive: true, force: true }); });
const until = async (is) => { for (let i = 0; i < 400; i++) { if (await is()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("It never came."); };
/** As project.cjs changes a file, without its containment. */
const changes = (dir) => ({ put: async (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); }, drop: async (file) => fs.rmSync(path.join(dir, file)) });
const gate = () => { let open; const shut = new Promise((r) => { open = r; }); return { shut, open }; };

/** A builder whose agent is played by `play({ prompt, system, session, tool, say, stopped })`, in the order of its turns; its tools go through the real door. */
function setUp(plays, more = {}) {
  const folder = path.join(root, "apps/one"), calls = [], runs = [], commits = [], marks = { files: [], merging: false }, checks = [], told = [];
  fs.mkdirSync(path.join(folder, "src/app"), { recursive: true });
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "The guide of this app\n");
  fs.writeFileSync(path.join(folder, "src/app/page.tsx"), "<p>Hello</p>\n<p>Hello</p>\n");
  const dirty = { files: [] }, did = (name) => async (id, ...a) => { calls.push([name, ...a]); return { ok: true, log: `${name} done` }; };
  const projects = {
    folder: () => folder, write: (_id, ...a) => changes(folder).put(...a), drop: (_id, ...a) => changes(folder).drop(...a), ready: did("ready"), add: did("add"), generate: did("generate"), migrate: did("migrate"), seed: did("seed"), start: did("start"), restart: did("restart"), stopped: () => false, wake() {},
    check: async () => { calls.push(["check"]); return checks.shift() || { ok: true, log: "" }; },
    log: () => "GET / 200", look: async (_id, o) => { calls.push(["look", o]); return o.screen > 1 ? null : Buffer.from(`${o.width}-${o.screen ?? 0}`); }, cancel: () => calls.push(["cancel"]), ...more.projects,
  };
  const git = { merging: async () => marks.merging, conflicts: async () => marks.files, changed: async () => dirty.files, commit: async (_d, { message }) => { commits.push(message); dirty.files = []; marks.merging = false; return { sha: String(commits.length) }; } };
  const run = ({ tools, onEvent, ...o }) => {
    const at = { stopped: false };
    runs.push(o);
    const rpc = async (method, params) => { const res = await fetch(tools.url, { method: "POST", headers: { authorization: `Bearer ${tools.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), body = await res.text(); if (!res.ok) throw new Error(body); return JSON.parse(body.slice(body.indexOf("\ndata: ") + 7)).result; };
    const tool = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return r.content; };
    (async () => {
      onEvent({ kind: "session", id: o.session || `s${runs.length}` });
      try { const end = await plays.shift()({ ...o, tool, rpc, say: (text) => onEvent({ kind: "text", text }), at }); onEvent({ kind: "done", ...end }); } catch (e) { onEvent({ kind: "done", ...(at.stopped ? { stopped: true } : { error: e.message }) }); }
    })();
    return { stop() { at.stopped = true; at.stop?.(); } };
  };
  const forgot = [], agent = { run, forget: async (list) => { forgot.push(...list); return []; } };
  const make = () => { const b = createBuilder({ dir: path.join(root, "chats"), projects, git, agents: { claude: agent, codex: agent, ...more.agents }, createDoor, nameOf: () => "Team list", answerText: (qs, picks) => qs.map((q, i) => `${q.question} ${picks[i]}`).join("\n"), on: { name: (...a) => told.push(a) }, ...more.deps }); built.push(b); return b; };
  return { b: make(), make, folder, calls, runs, commits, marks, dirty, checks, told, forgot, texts: (b, steps = true) => b.items("one").filter((i) => steps || i.kind !== "step").map((i) => `${i.kind}: ${i.text}`) };
}

test("a turn reads, writes, migrates, looks and finishes, and ends in one named version", async () => {
  const seen = {};
  const s = setUp([async ({ tool, rpc, say }) => {
    seen.tools = (await rpc("tools/list")).tools.map((t) => t.name);
    await tool("name_app", { name: "Lunch orders" });
    seen.list = (await tool("list_files", {}))[0].text;
    await tool("write_file", { path: "src/db/schema.ts", text: "export const orders = 1;\n" });
    await tool("migrate", {});
    seen.look = await tool("look", {});
    seen.early = await tool("finish", { done: "Orders." }).catch((e) => e.message);
    await tool("check", {});
    await tool("finish", { done: "Added orders." });
    say("Try the first page.");
  }], { deps: { person: () => ({ name: "Ada", email: "ada@example.com" }) } });
  s.b.send("one", "An app for lunch orders");
  expect(s.b.busy("one")).toBe(true);
  await until(() => !s.b.busy("one"));
  // Every tool the prompt names is there, and no other.
  const { prompt } = JSON.parse(fs.readFileSync(path.join(electron, "local-apps/shared.json"), "utf8"));
  expect(prompt).toContain(`you were given: ${seen.tools.slice(0, -1).join(", ")} and finish.`);
  expect(seen.list).toBe("AGENTS.md\nsrc/app/page.tsx");
  expect(s.calls.map(([n]) => n)).toEqual(["ready", "generate", "migrate", "seed", "look", "look", "look", "look", "check"]);
  expect(seen.look.map((c) => c.type)).toEqual(["image", "image", "image", "text"]);
  expect(seen.look[3].text).toStartWith("/: 2 laptop screens");
  expect(seen.early).toContain("Run check first");
  expect(s.told).toEqual([["one", "Lunch orders"]]);
  expect(s.commits).toEqual(["An app for lunch orders\n\nDone: Added orders.\n\nCo-Authored-By: Ada <ada@example.com>\n"]);
  expect(s.runs[0].system).toContain("The guide of this app");
  expect(s.runs[0].system).toContain("## THE APP\n\nTeam list");
  expect(s.runs[0].cwd).toBe(path.join(root, "chats/one"));
  expect(s.texts(s.b)).toContain("step: Updated the app: schema.ts");
  expect(s.texts(s.b).filter((t) => t.startsWith("step: Saved") || t.includes("(failed)"))).toEqual(["step: Saved a version"]);
  expect(s.b.row("one")).toMatchObject({ doing: null, ask: null, failed: false, agent: "claude" });
});

test("what is sent meanwhile waits and is read together, in the same conversation", async () => {
  const g = gate(), s = setUp([async ({ say }) => { await g.shut; say("One."); }, async ({ say }) => say("Two.")]);
  s.b.send("one", "First");
  await until(() => s.runs.length);
  s.b.send("one", "Second"); s.b.send("one", "Third");
  expect(s.b.items("one").filter((i) => i.queued).length).toBe(2);
  g.open();
  await until(() => !s.b.busy("one"));
  expect(s.runs.length).toBe(2);
  expect(s.runs[1].session).toBe("s1");
  expect(s.runs[1].prompt).toEndWith("Second\n\nThird");
  expect(s.runs[1].prompt).not.toContain("First");
  expect(s.texts(s.b, false)).toEqual(["user: First", "mate: One.", "user: Second", "user: Third", "mate: Two."]);
});

test("stop ends the step under way and saves what was done; nothing more is done for that turn", async () => {
  const g = gate(), after = []; let late;
  const s = setUp([async ({ tool, at }) => { await tool("write_file", { path: "a.ts", text: "1" }); at.stop = () => {}; await tool("check", {}).catch(() => {}); late = await tool("write_file", { path: "b.ts", text: "2" }).catch((e) => e.message); }],
    { projects: { check: () => g.shut.then(() => ({ ok: false, log: "" })) }, deps: { after: async (id, how) => after.push([id, how]) } });
  s.b.send("one", "Go");
  await until(() => s.b.row("one").doing === "Checking the app");
  const over = s.b.stop("one");
  g.open();
  await over;
  expect(s.calls).toContainEqual(["cancel"]);
  expect(late).toContain("This turn is over");
  expect(fs.existsSync(path.join(s.folder, "b.ts"))).toBe(false);
  expect(s.commits.length).toBe(1);
  expect(after).toEqual([["one", { outcome: "stopped" }]]);
  expect(s.texts(s.b).at(-1)).toBe("note: Stopped. What was done is kept. Send a message to go on.");
});

test("stopped with a message waiting, it goes on with that one", async () => {
  const s = setUp([({ at }) => new Promise((_, no) => { at.stop = () => no(new Error("stopped")); }), async ({ say }) => say("Two.")]);
  s.b.send("one", "First");
  await until(() => s.runs.length);
  s.b.send("one", "Second");
  await s.b.stop("one");
  await until(() => !s.b.busy("one"));
  expect(s.texts(s.b, false)).toEqual(["user: First", "note: Stopped. Going on with your next message.", "user: Second", "mate: Two."]);
});

test("an app that only waits for the others can be stopped too, and its message is told with the next", async () => {
  const g = gate(), s = setUp([() => g.shut.then(() => ({})), () => g.shut.then(() => ({})), async ({ say }) => say("Here.")]);
  s.b.send("a", "A"); s.b.send("b", "B"); s.b.send("one", "Make it blue");
  expect(s.b.row("one").doing).toBe("Waiting for another app to finish");
  await s.b.stop("one");
  expect(s.b.busy("one")).toBe(false);
  expect(s.b.items("one").map((i) => [i.text, i.queued])).toEqual([["Make it blue", undefined], ["Stopped. What was done is kept. Send a message to go on.", undefined]]);
  await until(() => s.runs.length === 2);
  g.open();
  await until(() => !s.b.busy("a") && !s.b.busy("b"));
  s.b.send("one", "Go on"); await until(() => !s.b.busy("one"));
  expect(s.runs[2].prompt).toContain("Make it blue");
});

// What the agents' own files and programs say, and what the owner reads.
const SIGN_IN = "Claude Code is not signed in. Sign in under Settings, Plans, then send your message again.";
const ENDS = [
  ["claude", "Claude Code is not installed.", "Claude Code is not installed. Get it under Settings, Plans, then send your message again."],
  ["codex", "Codex is not installed.", "Codex is not installed. Get it under Settings, Plans, then send your message again."],
  ["claude", "Not logged in \u00b7 Please run /login", SIGN_IN],
  ["claude", 'Failed to authenticate. API Error: 401 {"type":"error"}', SIGN_IN],
  ["codex", "Your access token could not be refreshed because it has expired. Please log out and sign in again.", SIGN_IN.replace("Claude Code", "Codex")],
  ["claude", "Stopped: this would have used an API key, not your Claude plan.", "Claude Code is signed in with a key, not a Claude plan. Sign in with the plan under Settings, Plans, then send your message again."],
  ["claude", "You've hit your limit \u00b7 resets 3pm", "Your Claude plan has reached its limit. Send your message again after 3pm."],
  ["claude", "You've hit your session limit \u00b7 resets 3:30pm (Europe/Paris)", "Your Claude plan has reached its limit. Send your message again after 3:30pm."],
  ["codex", "You've hit your usage limit. Try again at 3pm.", "Your ChatGPT plan has reached its limit. Send your message again after 3pm."],
  ["codex", "You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours.", "Your ChatGPT plan has reached its limit. Send your message again in 2 days 3 hours."],
  ["codex", "You've hit your usage limit.", "Your ChatGPT plan has reached its limit. Send your message again later."],
  ["claude", 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}', "Claude is busy. Send your message again in a minute."],
  ["claude", "Unable to connect. Is the computer able to access the url?", "Claude could not be reached. Check your connection, then send your message again."],
];

test("a plan or a program that cannot go on ends in one plain line with one thing to do", async () => {
  for (const [agent, error, words] of ENDS) expect(trouble(agent, error)).toEqual({ waits: true, words });
  expect(trouble("claude", `|${Math.floor(Date.now() / 1000) + 3600}`.replace("|", "Claude AI usage limit reached|")).words).toMatch(/^Your Claude plan has reached its limit\. Send your message again after \d/);
  expect(trouble("codex", "Codex stopped unexpectedly. Send your message again.")).toEqual({ waits: false, words: "Codex stopped unexpectedly. Send your message again." });
  expect(trouble("codex", "thread 'main' panicked at src/x.rs:9\n{...}")).toEqual({ waits: false, words: "Codex could not finish. Send your message again." });
});

test("what waited when the plan ran out is not tried in vain, stays in the chat and is told with the next message", async () => {
  const g = gate(), s = setUp([async () => { await g.shut; return { error: "You've hit your limit \u00b7 resets 3pm" }; }, async ({ say }) => say("Back.")]);
  s.b.send("one", "First"); await until(() => s.runs.length);
  s.b.send("one", "Second"); g.open();
  await until(() => !s.b.busy("one"));
  expect(s.runs.length).toBe(1);
  expect(s.b.items("one").filter((i) => i.kind === "error").map((i) => i.text)).toEqual(["Your Claude plan has reached its limit. Send your message again after 3pm."]);
  expect(s.b.items("one").some((i) => i.queued)).toBe(false);
  expect(s.b.row("one")).toMatchObject({ failed: true, doing: null });
  s.b.send("one", "Go on"); await until(() => !s.b.busy("one"));
  expect(s.runs[1].prompt).toContain("Second");
  expect(s.b.row("one").failed).toBe(false);
});

test("what went wrong on this Mac is one line, without the log behind it", async () => {
  const s = setUp([], { projects: { ready: async () => { throw new Error("Its packages could not be installed: error: 1\nerror: 2\n at x"); } } });
  s.b.send("one", "Go"); await until(() => !s.b.busy("one"));
  expect(s.texts(s.b, false).at(-1)).toBe("error: Its packages could not be installed. Send your message again.");
});

test("a turn that may not start says why and touches nothing; changes made by hand are saved first", async () => {
  const s = setUp([], { deps: { before: async () => { throw new Error("Somebody else is building this app now."); }, after: async () => { throw new Error("never"); } } });
  s.dirty.files = ["src/app/page.tsx"];
  s.b.send("one", "Go");
  await until(() => !s.b.busy("one"));
  expect(s.commits).toEqual(["Changes made in the folder\n"]);
  expect(s.runs).toEqual([]);
  expect(s.texts(s.b).at(-1)).toBe("error: Somebody else is building this app now.");
  expect(s.b.row("one").failed).toBe(true);
});

test("a question does not hold up the turn, and its answer is a message", async () => {
  const s = setUp([async ({ tool, say }) => { await tool("ask_owner", { questions: [{ question: "Which feel?", options: [{ label: "Calm", colors: ["#123456", "red"] }, { label: "Bold" }] }] }); say("Built it calm."); }, async ({ say }) => say("Now bold.")]);
  s.b.send("one", "Go");
  await until(() => !s.b.busy("one"));
  const { ask } = s.b.row("one");
  expect(ask.questions).toEqual([{ question: "Which feel?", options: [{ label: "Calm", colors: ["#123456"] }, { label: "Bold" }] }]);
  s.b.answer("one", "other", { 0: "Bold" });
  s.b.answer("one", ask.id, { 0: "Bold" });
  await until(() => !s.b.busy("one"));
  expect(s.b.row("one").ask).toBe(null);
  expect(s.runs[1].prompt).toEndWith("Which feel? Bold");
});

test("on the other agent the builder is told what was said; back on the first, only the rest", async () => {
  const s = setUp([async ({ say }) => say("Made it blue."), async ({ say }) => say("Made it green."), async ({ say }) => say("Fine.")]);
  const send = async (t) => { s.b.send("one", t); await until(() => !s.b.busy("one")); };
  await send("Blue please");
  s.b.setModel("one", { agent: "codex" });
  await send("Green please");
  expect(s.runs[1].session).toBeUndefined();
  expect(s.runs[1].prompt).toContain("Made it blue.");
  s.b.setModel("one", { agent: "claude" });
  await send("Good?");
  expect(s.runs[2].session).toBe("s1");
  expect(s.runs[2].prompt).toContain("Made it green.");
  expect(s.runs[2].prompt).not.toContain("Made it blue.");
  await s.b.remove("one");
  expect(s.forgot.map((c) => c.id)).toEqual(["s1", "s2"]);
  expect(s.b.items("one")).toEqual([]);
});

test("a conversation the agent no longer has is begun again with what was said", async () => {
  const s = setUp([async ({ say }) => say("One."), async () => ({ gone: true, error: "gone" }), async ({ say }) => say("Two.")]);
  s.b.send("one", "First"); await until(() => !s.b.busy("one"));
  s.b.send("one", "Second"); await until(() => !s.b.busy("one"));
  expect(s.runs[2].session).toBeUndefined();
  expect(s.runs[2].prompt).toContain("First");
  expect(s.texts(s.b, false).at(-1)).toBe("mate: Two.");
});

test("conflicts are solved inside the turn that is ending, and count as solved only when check passes", async () => {
  const solved = [], fix = (s) => async ({ tool, system }) => { expect(system).toContain("## WORKSPACE NOTE\n\nThese files have conflicts."); expect(system).toContain("src/app/page.tsx"); await tool("write_file", { path: "src/app/page.tsx", text: "both\n" }); s().marks.files = []; };
  let s; const conflicts = ["src/app/page.tsx"];
  s = setUp([async ({ say }) => say("Done."), fix(() => s), async ({ say }) => say("Again."), fix(() => s)], { deps: { after: async (id) => { s.marks.files = conflicts; s.marks.merging = true; solved.push(await s.b.solve(id, { conflicts, theirs: "abc" })); } } });
  s.b.send("one", "Go"); await until(() => !s.b.busy("one"));
  expect(solved).toEqual([true]);
  expect(s.commits.at(-1)).toBe("Joined with the version saved elsewhere\n");
  s.checks.push({ ok: false, log: "no" });
  s.b.send("one", "More"); await until(() => !s.b.busy("one"));
  expect(solved).toEqual([true, false]);
  expect(s.commits.length).toBe(3);
  expect(await s.b.solve("one", { conflicts })).toBe(false); // no turn is ending
});

test("two sides that went together but no longer pass are put right the same way", async () => {
  let s, solved, note;
  s = setUp([async ({ say }) => say("Done."), async ({ system }) => { note = system.split("## WORKSPACE NOTE")[1]; }], { deps: { after: async (id) => { solved = await s.b.solve(id, { conflicts: [], theirs: "abc", log: "page.tsx: no such name" }); } } });
  s.b.send("one", "Go"); await until(() => !s.b.busy("one"));
  expect(solved).toBe(true);
  expect(note).toContain("version abc are joined");
  expect(note).toContain("page.tsx: no such name");
  expect(note).not.toContain("have conflicts");
});

test("a turn cut by quitting is told of on the next start, and is not run again", async () => {
  const s = setUp([({ at }) => new Promise((_, no) => { at.stop = () => no(new Error("stopped")); })]);
  s.b.send("one", "Go");
  await until(() => s.runs.length);
  s.b.send("one", "And this");
  await s.b.close();
  const again = s.make();
  again.start();
  expect(s.texts(again).slice(-2).map((t) => t.slice(0, 32).trim())).toEqual(["note: The app closed while the b", "note: The app closed before the"]);
  expect(again.items("one").some((i) => i.queued)).toBe(false);
  expect(again.busy("one")).toBe(false);
  expect(s.runs.length).toBe(1);
});

test("the file tools stay in the project", async () => {
  const dir = path.join(root, "p"), out = path.join(root, "secret"), files = createFiles({ root: dir, ...changes(dir), locked: ["src/proxy.ts"], forbidden: ["middleware.ts"], notes: { "color.md": "Colour" } });
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true }); fs.mkdirSync(path.join(dir, "node_modules/x"), { recursive: true }); fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "key"), "secret"); fs.writeFileSync(path.join(dir, ".env.local"), "secret"); fs.writeFileSync(path.join(dir, "node_modules/x/a.js"), "secret"); fs.writeFileSync(path.join(dir, ".git/config"), "secret");
  fs.symlinkSync(out, path.join(dir, "away")); fs.symlinkSync(path.join(out, "key"), path.join(dir, "key.ts"));
  for (const p of ["../secret/key", path.join(out, "key"), "a/../../secret/key", ".git/config", ".GIT/config", "src/.git/hooks/x", ".env", ".env.local", ".ENV.local", "node_modules/x/a.js", ".next/x", "away/key", "key.ts", "", "a//b", "a\u0000b", "．git/config"]) {
    expect(() => files.read(p)).toThrow();
    await expect(files.write(p, "x")).rejects.toThrow();
    await expect(files.delete(p)).rejects.toThrow();
  }
  for (const p of ["src/proxy.ts", "SRC/Proxy.ts", "src/casuro/env.ts", "src/casuro/new.ts", "middleware.ts", "design-notes/color.md"]) await expect(files.write(p, "x")).rejects.toThrow();
  expect(fs.readFileSync(path.join(out, "key"), "utf8")).toBe("secret");
  expect(files.search("secret")).toBe("Nothing has that.");
  expect(files.read("design-notes/color.md")).toBe("Colour");
  for (const p of ["src/app/[id]/page.tsx", "src/app/(group)/%5Fx/page.tsx", ".gitignore"]) { await files.write(p, "a\nb\nc"); expect(files.read(p, { from: 2, lines: 1 })).toBe("b\n\n(lines 2 to 2 of 3)"); }
  expect(files.list("src/app/[id]")).toBe("src/app/[id]/page.tsx");
  await files.write("x.ts", "one one $&");
  await expect(files.edit("x.ts", "one", "two")).rejects.toThrow("2 times");
  await files.edit("x.ts", "$&", "$1"); await files.edit("x.ts", "one", "two", true);
  expect(files.read("x.ts")).toBe("two two $1");
  await files.delete("x.ts");
  expect(() => files.read("x.ts")).toThrow("There is no x.ts");
});

test("a folder swapped for a link just as a file is opened gives nothing away", () => {
  const dir = path.join(root, "p"), out = path.join(root, "secret"), files = createFiles({ root: dir, ...changes(dir) }), open = fs.openSync;
  fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.mkdirSync(out);
  fs.writeFileSync(path.join(dir, "src/key"), "mine"); fs.writeFileSync(path.join(out, "key"), "secret");
  for (const back of [false, true]) {
    fs.openSync = (...a) => { fs.renameSync(path.join(dir, "src"), path.join(dir, "was")); fs.symlinkSync(out, path.join(dir, "src")); const fd = open(...a); if (back) { fs.rmSync(path.join(dir, "src")); fs.renameSync(path.join(dir, "was"), path.join(dir, "src")); } return fd; };
    try { expect(() => files.read("src/key")).toThrow(back ? "changed while" : "is a link"); } finally { fs.openSync = open; }
    if (!back) { fs.rmSync(path.join(dir, "src")); fs.renameSync(path.join(dir, "was"), path.join(dir, "src")); }
  }
  expect(files.read("src/key")).toBe("mine");
});

test("on a model of Mates the same tools run here, the chat goes along both ways, and being out of credits is one line", async () => {
  const asked = [], opened = [], sse = (...es) => new Response(es.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n");
  const part = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] }), usage = { choices: [], usage: { prompt_tokens: 900, completion_tokens: 100 } };
  const answers = [
    () => sse(part({ tool_calls: [{ index: 0, id: "c1", function: { name: "write_file", arguments: '{"path":"src/a.ts",' } }] }), part({ tool_calls: [{ index: 0, function: { arguments: '"text":"1"}' } }, { index: 1, id: "c2", function: { name: "look", arguments: "{}" } }] }, "tool_calls"), usage),
    () => Response.json({ error: { message: "Busy" } }, { status: 502 }),
    () => sse(part({ content: "It is " }), part({ content: "written." }, "stop"), usage),
    () => Response.json({ error: { message: "Out of credits" } }, { status: 402 }),
  ];
  const cloud = createCloudAgent({
    open: async (o) => { opened.push(o); return { baseUrl: "https://casuro.test/v1", token: "t", name: "mates/mac-builder", runs: "a/b", contextLength: 100_000, expiresAt: Date.now() + 3_600_000 }; },
    fetch: (url, init) => (String(url).startsWith("https://casuro.test") ? (asked.push(JSON.parse(init.body)), Promise.resolve(answers.shift()())) : fetch(url, init)), pause: async () => {},
  });
  const s = setUp([async ({ say }) => { say("Hello from Claude."); return {}; }, async ({ prompt, say }) => { expect(prompt).toContain("It is written."); say("Back."); return {}; }], { agents: { cloud } });
  const turn = async (words) => { s.b.send("one", words); await until(() => !s.b.busy("one")); };
  await turn("First");
  s.b.setModel("one", { agent: "cloud", model: "casuro/auto", effort: "low" });
  await turn("Write it");
  expect(opened[0]).toMatchObject({ model: "casuro/auto", effort: "low" });
  expect(asked[0].messages[1].content).toContain("Hello from Claude.");
  expect(asked[0].tools.map((t) => t.function.name)).toContain("check");
  expect(fs.readFileSync(path.join(s.folder, "src/a.ts"), "utf8")).toBe("1");
  expect(asked[1].messages.slice(2).map((m) => m.role)).toEqual(["assistant", "tool", "tool", "user"]);
  expect(asked[1].messages.at(-1).content[1].image_url.url).toStartWith("data:image/jpeg;base64,");
  expect(asked[2]).toEqual(asked[1]); // asked again after a moment
  expect(s.b.row("one")).toMatchObject({ agent: "cloud", model: "casuro/auto", effort: "low", failed: false, context: { used: 1000, of: 80_000 } });
  await turn("More");
  expect(JSON.stringify(asked[3].messages)).toContain("It is written.");
  expect(JSON.stringify(asked[3].messages)).not.toContain("base64"); // looked at already
  expect(s.texts(s.b, false).at(-1)).toBe("error: You are out of credits. Add some under Settings, Billing, then send your message again.");
  s.b.setModel("one", { agent: "claude" });
  await turn("And back");
  expect(s.texts(s.b, false).at(-1)).toBe("mate: Back.");
  await s.b.remove("one");
  expect(fs.existsSync(path.join(root, "chats/one"))).toBe(false);
});

test("its owner's message publishes it once the version is saved; one a mate sent on its own does not", async () => {
  const did = [], online = { status: async () => ({ is: "live", whoCanOpen: "public" }), logs: async () => "error: no visitor", run: async (_id, on) => { did.push(["run", on]); }, who: async (_id, to) => { did.push(["who", to]); }, publish: async () => { did.push(["publish", s.commits.length]); return "Publishing. It takes a few minutes."; } }, refused = [];
  const acts = async ({ tool }) => { for (const [name, args] of [["publish_app", {}], ["set_app_running", { running: false }], ["set_app_visibility", { visibility: "private" }]]) await tool(name, args).catch((e) => refused.push(e.message)); };
  const s = setUp([async (o) => {
    expect((await o.tool("app_status", {}))[0].text).toContain("public");
    expect((await o.tool("app_logs", {}))[0].text).toBe("error: no visitor");
    await o.tool("write_file", { path: "a.txt", text: "a" });
    s.dirty.files = ["a.txt"];
    await acts(o);
  }, acts, async ({ tool }) => { await tool("publish_app", {}); throw new Error("It broke"); }], { deps: { online } });
  s.b.send("one", "Fix it, publish it, pause it and make it private");
  await until(() => !s.b.busy("one"));
  expect(did).toEqual([["run", false], ["who", "private"], ["publish", 1]]);
  expect(s.texts(s.b)).toContain("note: Publishing. It takes a few minutes.");
  s.b.send("one", "Publish it", { unprompted: true });
  await until(() => !s.b.busy("one"));
  expect([did.length, refused.length]).toEqual([3, 3]);
  expect(refused[0]).toContain("needs the owner's own message");
  s.b.send("one", "Publish it");
  await until(() => !s.b.busy("one"));
  expect(did.length).toBe(3); // a turn that failed puts nothing live
});
