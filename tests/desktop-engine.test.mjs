import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { createEngine } from "../apps/desktop/electron/engine.cjs";
import { createModels } from "../apps/desktop/electron/models.cjs";

let root, store, engine, runs, told, clock, removed, forgotten, stuck;
const settle = () => new Promise((r) => setTimeout(r, 5));

/** An agent that does nothing until the test says so. */
const agent = (name) => ({
  async forget(list) { forgotten.push(...list.map((c) => c.id)); return stuck ? list : []; },
  run(o) {
    const r = { name, ...o, over: false,
      say: (text) => o.onEvent({ kind: "text", text }),
      session: (id) => o.onEvent({ kind: "session", id }),
      end: async (e = {}) => { r.over = true; o.onEvent({ kind: "done", ...e }); await settle(); } };
    runs.push(r);
    return { stop: () => { if (!r.over) void r.end({ stopped: true }); } };
  },
});
function make(more) {
  return createEngine({
    ...more,
    store, agents: { claude: agent("claude"), codex: agent("codex") }, now: () => clock,
    door: { open: async () => ({ server: {}, close() { told.closed++; } }) },
    browser: { remove: async (id) => { removed.push(id); } },
    notify: (n) => told.notices.push(n), on: { cleared: (id) => told.cleared.push(id), item: (_id, i) => told.items.push(i) },
  });
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-engine-"));
  store = openStore(root); runs = []; removed = []; forgotten = []; stuck = false; told = { notices: [], items: [], cleared: [], closed: 0 }; clock = new Date(2026, 11, 24, 10).getTime();
  engine = make();
});
afterEach(async () => { await engine.close(); fs.rmSync(root, { recursive: true, force: true }); });

const mate = (name = "Ada", agent = "claude") => engine.create({ name, job: "Chase quotes", face: "koala", agent });
const of = (id) => engine.mates().find((m) => m.id === id);
const chat = (id) => engine.chat(id).map((i) => `${i.kind}${i.queued ? " queued" : ""}: ${i.text}`);

test("a message is a turn, answered in the chat", async () => {
  const id = mate();
  engine.send(id, " Hello ");
  await settle();
  expect(of(id)).toMatchObject({ status: "working", doing: "Thinking", since: clock });
  expect(runs[0].prompt).toEndWith("Hello");
  expect(runs[0].system).toContain("Chase quotes");
  runs[0].session("s1"); runs[0].say("Hi there");
  await runs[0].end();
  expect(chat(id)).toEqual(["user: Hello", "mate: Hi there"]);
  expect(of(id)).toMatchObject({ status: "idle", doing: null, since: null, unread: true });
  expect(told.notices).toEqual([{ kind: "done", mateId: id, title: "Ada", body: "Hi there" }]);
  expect(told.closed).toBe(1);
  engine.seen(id);
  expect(of(id).unread).toBe(false);

  engine.send(id, "And now?");
  await settle();
  expect(runs[1].prompt).not.toContain("Hi there"); // the agent has the conversation already
});

test("messages sent while it works wait, are shown so, and are read together", async () => {
  const id = mate();
  engine.send(id, "one"); await settle();
  clock += 1000; engine.send(id, "two"); engine.send(id, "three");
  expect(runs.length).toBe(1);
  expect(chat(id)).toEqual(["user: one", "user queued: two", "user queued: three"]);
  clock += 1000; runs[0].say("did one"); clock += 1000; await runs[0].end();
  expect(runs.length).toBe(2);
  expect(runs[1].prompt).toEndWith("two\n\nthree");
  // Below the answer they waited for, and later than it.
  expect(chat(id)).toEqual(["user: one", "mate: did one", "user: two", "user: three"]);
  const times = engine.chat(id).map((i) => i.at);
  expect(times).toEqual([...times].sort((a, b) => a - b));
});

test("three at once; the rest wait; one that waits for its owner gives up its place", async () => {
  const ids = ["A", "B", "C", "D", "E"].map((n) => mate(n));
  for (const id of ids) { clock++; engine.send(id, "go"); }
  await settle();
  expect(runs.length).toBe(3);
  expect(of(ids[3])).toMatchObject({ status: "working", doing: "Waiting for another mate to finish" });
  const asked = engine.ask(ids[0], { kind: "question", title: "Which one?" });
  await settle();
  expect(runs.length).toBe(4);
  await runs[1].end();
  expect(runs.length).toBe(5);
  engine.answer(engine.needs()[0].id, { yes: true, text: "The blue one" });
  expect(await asked).toEqual({ answer: "yes", yes: true, text: "The blue one" });
});

test("a need waits, shows, is answered once and stays in the chat", async () => {
  const id = mate();
  engine.send(id, "go"); await settle();
  const asked = engine.ask(id, { kind: "approve", title: "Press Send", site: "gmail.com", fields: [{ label: "To", value: "bo@x.com" }] });
  expect(of(id)).toMatchObject({ status: "waiting", doing: "Waiting for you" });
  const [need] = engine.needs();
  expect(need).toMatchObject({ mateId: id, kind: "approve", site: "gmail.com", fields: [{ label: "To", value: "bo@x.com" }] });
  expect(told.notices.at(-1)).toMatchObject({ title: "Ada needs you", body: "Press Send" });
  engine.answer(need.id, { yes: "true" }); // only a real true is a yes
  expect(await asked).toEqual({ answer: "no", yes: false });
  engine.answer(need.id, { yes: true });
  expect(chat(id)).toEqual(["user: go", "note: You said no: Press Send"]);
  expect(of(id).status).toBe("working");
});

test("an answer is yes, always or no", async () => {
  const id = mate();
  engine.send(id, "go");
  await settle();
  for (const [reply, always, answer] of [["yes", null, "yes"], ["always", null, "yes"], ["always", "Always for this site", "always"], ["no", "Always for this site", "no"], ["maybe", null, "no"]]) {
    const asked = engine.ask(id, { kind: "approve", title: "Press Send", always });
    expect(engine.needs()[0].always).toBe(always);
    engine.answer(engine.needs()[0].id, { answer: reply });
    expect((await asked).answer).toBe(answer);
  }
  expect(chat(id)).toContain("note: You said always: Press Send");
});

test("stop answers no, ends the turn, and what waited goes next", async () => {
  const id = mate();
  engine.send(id, "one"); await settle();
  engine.send(id, "two");
  const asked = engine.ask(id, { kind: "approve", title: "Pay" });
  await engine.stop(id);
  expect(await asked).toEqual({ answer: "no", yes: false });
  expect(engine.needs()).toEqual([]);
  await settle();
  runs[0].say("too late");
  expect(chat(id)).toEqual(["user: one", "note: Stopped.", "user: two"]);
  expect(runs.length).toBe(2);
  expect(told.notices.filter((n) => n.title === "Ada")).toEqual([]);
});

test("without a turn, or after its agent let go, the answer is no", async () => {
  const id = mate();
  expect(await engine.ask(id, { kind: "approve", title: "Pay" })).toEqual({ answer: "no", yes: false });
  engine.send(id, "go"); await settle();
  const gone = new AbortController(), asked = engine.ask(id, { kind: "approve", title: "Pay" }, gone.signal);
  gone.abort();
  expect(await asked).toEqual({ answer: "no", yes: false });
  const last = engine.ask(id, { kind: "approve", title: "Pay" });
  await runs[0].end({ error: "Usage limit reached" });
  expect(await last).toEqual({ answer: "no", yes: false });
  expect(chat(id).at(-1)).toBe("error: Usage limit reached");
  expect(told.notices.at(-1)).toEqual({ kind: "failed", mateId: id, title: "Ada", body: "Could not finish. Open the chat to see why." });
});

test("the agent's own conversation is kept, and started anew with the chat when it is gone or changed", async () => {
  const id = mate();
  engine.send(id, "The code word is teal"); await settle();
  expect(runs[0].prompt).not.toContain("Background");
  runs[0].onEvent({ kind: "session", id: "s1" }); await runs[0].end();
  expect(store.mate(id).sessions).toEqual({ claude: "s1" });

  const seen = []; // the options as the engine gave them: the stand-in's own `session` hides that one
  const real = createEngine({ store, now: () => clock, door: { open: async () => ({ server: {}, close() {} }) }, agents: { claude: { run(o) { seen.push(o); return { stop() {} }; } }, codex: { run(o) { seen.push(o); return { stop() {} }; } } } });
  real.send(id, "And?"); await settle();
  expect(seen[0].session).toBe("s1");
  seen[0].onEvent({ kind: "done", error: "No conversation found", gone: true }); await settle();
  expect(seen.length).toBe(2);
  expect(seen[1].session).toBeUndefined();
  expect(seen[1].prompt).toContain("Owner: The code word is teal");
  expect(seen[1].prompt.match(/And\?/g).length).toBe(1);
  seen[1].onEvent({ kind: "session", id: "s2" }); seen[1].onEvent({ kind: "done" }); await settle();
  expect(real.chat(id).some((i) => i.kind === "error")).toBe(false);

  real.update(id, { agent: "codex" });
  real.send(id, "Now you"); await settle();
  expect(seen[2].session).toBeUndefined();
  expect(seen[2].prompt).toContain("teal");
  seen[2].onEvent({ kind: "session", id: "c1" }); seen[2].onEvent({ kind: "done" }); await settle();
  // Claude's own is kept, and it is told what was said to Codex when it is back.
  expect(store.mate(id).sessions).toEqual({ claude: "s2", codex: "c1" });
});

test("back on an agent that had the chat, it is told only what it missed, also a message another one never got to", async () => {
  const id = mate(), turn = async (text, session, answer) => { clock += 1000; engine.send(id, text); await settle(); const r = runs.at(-1); if (session) { r.session(session); clock += 1000; r.say(answer); } clock += 1000; await r.end(session ? {} : { error: "Codex is not signed in." }); return r; };
  await turn("one", "s1", "did one");
  engine.update(id, { agent: "codex" });
  expect((await turn("two", "c1", "did two")).prompt).toContain("Owner: one\n\nAda: did one\n\n---");
  await turn("three"); // it never began
  engine.update(id, { agent: "claude" });
  const back = await turn("four", "s1", "did four");
  expect(back.prompt).toContain("Owner: two\n\nAda: did two\n\nOwner: three\n\n---"); expect(back.prompt).not.toContain("did one");
  expect((await turn("five", "s1", "did five")).prompt).not.toContain("Background");
  // Cut by the app closing in the middle of a turn, it still knows what it said in it.
  clock += 1000; engine.send(id, "six"); await settle(); runs.at(-1).session("s1"); clock += 1000; runs.at(-1).say("half of six");
  await engine.close(); engine = make(); engine.start();
  clock += 1000; expect((await turn("seven", "s1", "did seven")).prompt).not.toContain("six");
  engine.update(id, { agent: "codex" });
  const codex = await turn("eight", "c1", "did eight");
  expect(codex.prompt).toContain("Owner: three"); expect(codex.prompt).toContain("Ada: half of six"); expect(codex.prompt).not.toContain("did two");
  await engine.clearChat(id);
  expect((await turn("nine", "c2", "x")).prompt).not.toContain("Background"); expect(forgotten.sort()).toEqual(["c1", "s1"]);
});

test("what is said is kept with who was signed in, an answer with who asked", async () => {
  await engine.close(); let who = "ada"; engine = make({ speaker: () => who });
  const id = mate(); engine.send(id, "one"); await settle(); who = "bo"; runs[0].say("did one"); engine.send(id, "two"); await runs[0].end(); await settle(); runs[1].say("did two"); await runs[1].end();
  who = null; engine.send(id, "three"); await settle(); runs[2].say("did three"); await runs[2].end();
  expect(engine.chat(id).map((i) => [i.text, i.by])).toEqual([["one", "ada"], ["did one", "ada"], ["two", "bo"], ["did two", "bo"], ["three", undefined], ["did three", undefined]]);
});

test("a turn that waits to be told what was said can be stopped", async () => {
  await engine.close();
  let given; engine = make({ tell: (_id, _what, signal) => new Promise((r) => { given = signal; signal.addEventListener("abort", () => r("")); }) });
  const id = mate(); engine.send(id, "one"); await settle();
  expect(of(id).status).toBe("working"); expect(runs).toEqual([]);
  await engine.stop(id);
  expect(given.aborted).toBe(true); expect(chat(id)).toEqual(["user: one", "note: Stopped."]); expect(runs).toEqual([]);
});

test("a turn cut by the app closing is said on the next start, and not run again", async () => {
  const id = mate();
  engine.send(id, "one"); await settle(); engine.send(id, "two");
  const asked = engine.ask(id, { kind: "approve", title: "Pay" });
  await engine.close();
  expect(await asked).toEqual({ answer: "no", yes: false });
  expect(runs[0].over).toBe(true);
  runs = []; engine = make(); engine.start(); await settle();
  expect(runs).toEqual([]);
  expect(of(id)).toMatchObject({ status: "idle", unread: true });
  const said = chat(id);
  expect(said.slice(0, 2)).toEqual(["user: one", "user: two"]);
  expect(said[2]).toContain("not finished");
  expect(said[3]).toContain("Send it again");
  await engine.close(); engine = make(); engine.start();
  expect(chat(id).length).toBe(4); // said once
});

test("a due routine is a turn with its name, never twice at once", async () => {
  const id = mate();
  engine.saveRoutine(id, { name: "Morning check", task: "Look for late replies", schedule: { every: "minutes", minutes: 15 } });
  engine.tick(); expect(runs.length).toBe(0);
  clock += 15 * 60_000; engine.tick(); await settle();
  expect(runs.length).toBe(1);
  expect(runs[0].prompt).toContain("Look for late replies");
  expect(engine.chat(id)[0]).toMatchObject({ kind: "user", text: "Look for late replies", routine: "Morning check" });
  clock += 15 * 60_000; engine.tick(); engine.runRoutine(id, engine.routines(id)[0].id); await settle();
  await runs[0].end();
  expect(runs.length).toBe(1);
  clock += 15 * 60_000; engine.tick(); await settle();
  expect(runs.length).toBe(2);
});

test("a routine keeps its time when renamed, and gets a new one when its schedule or pause changes", () => {
  const id = mate(), schedule = { every: "minutes", minutes: 30 };
  const r = engine.saveRoutine(id, { name: "A", task: "t", schedule });
  expect(r.said).toBe("Every 30 minutes");
  clock += 60_000;
  expect(engine.saveRoutine(id, { id: r.id, name: "B", task: "t", schedule }).nextAt).toBe(r.nextAt);
  engine.saveRoutine(id, { id: r.id, name: "B", task: "t", schedule, paused: true });
  clock += 3_600_000;
  expect(engine.saveRoutine(id, { id: r.id, name: "B", task: "t", schedule, paused: false }).nextAt).toBe(clock + 1_800_000);
  engine.removeRoutine(id, r.id);
  expect(engine.routines(id)).toEqual([]);
  expect(() => engine.saveRoutine(id, { name: "A", task: "", schedule })).toThrow();
  expect(() => engine.saveRoutine(id, { id: "zzz", name: "A", task: "t", schedule })).toThrow("no such routine");
});

test("one mate's broken routines do not hold up another's", async () => {
  const a = mate("A"), b = mate("B");
  store.saveRoutines(a, [{ id: "x", nextAt: 0, schedule: { every: "never" } }]);
  engine.saveRoutine(b, { name: "R", task: "t", schedule: { every: "minutes", minutes: 15 } });
  clock += 16 * 60_000;
  const quiet = console.error; console.error = () => {};
  try { engine.tick(); } finally { console.error = quiet; }
  await settle();
  expect(runs.length).toBe(1);
});

test("clearing the chat forgets the agent's conversation too, and keeps the notes", async () => {
  const id = mate();
  engine.saveNotes(id, "- keep me");
  engine.send(id, "one"); await settle(); runs[0].onEvent({ kind: "session", id: "s1" });
  engine.send(id, "two");
  await engine.clearChat(id); await settle();
  expect(engine.chat(id)).toEqual([]);
  expect(told.cleared).toEqual([id]);
  expect(store.mate(id)).toMatchObject({ sessions: {}, conversations: [] });
  expect(forgotten).toEqual(["s1"]);
  expect(engine.notes(id)).toBe("- keep me");
  expect(runs.length).toBe(1);
});

test("removing a mate stops it and forgets its browser", async () => {
  const id = mate();
  engine.send(id, "one"); await settle(); engine.send(id, "two");
  await engine.remove(id); await settle();
  expect(engine.mates()).toEqual([]);
  expect(runs.length).toBe(1);
  expect(runs[0].over).toBe(true);
  expect(removed).toEqual([id]);
  expect(() => engine.send(id, "x")).toThrow("no such mate");
});

test("the template it was made from outlives a changed job", () => {
  const id = engine.create({ name: "F", job: "a", face: "koala", agent: "claude", template: "follow-up" });
  engine.update(id, { job: "b", template: "other" });
  expect(of(id)).toMatchObject({ job: "b", template: "follow-up" });
  expect(of(mate()).template).toBeNull();
});

test("only what may be changed is changed", () => {
  const id = mate();
  engine.update(id, { name: "  Bo  ", id: "other", sessions: { claude: "x" }, createdAt: 1 });
  expect(store.mate(id)).toMatchObject({ id, name: "Bo", sessions: {} });
  expect(() => engine.update(id, { agent: "other" })).toThrow();
  expect(() => engine.create({ name: "x", agent: "gpt" })).toThrow();
});

test("every conversation it ever began goes with the chat, and one that stays is said", async () => {
  const id = mate();
  engine.send(id, "one"); await settle(); runs[0].session("s1"); await runs[0].end();
  engine.update(id, { agent: "codex" });
  engine.send(id, "two"); await settle(); runs[1].onEvent({ kind: "session", id: "c1", home: "/h" }); runs[1].session("c1"); await runs[1].end();
  expect(store.mate(id).conversations).toEqual([{ agent: "claude", id: "s1" }, { agent: "codex", id: "c1", home: "/h" }]);
  stuck = true;
  await engine.clearChat(id);
  expect(forgotten).toEqual(["s1", "c1"]);
  expect(chat(id)[0]).toContain("still keeps a copy");
  stuck = false; forgotten = [];
  await engine.remove(id);
  expect(forgotten).toEqual(["s1", "c1"]);
});

test("nothing comes in while a mate is being removed or its chat cleared", async () => {
  const id = mate();
  engine.saveRoutine(id, { name: "R", task: "t", schedule: { every: "minutes", minutes: 15 } });
  const [r] = engine.routines(id);
  engine.send(id, "one"); await settle();
  clock += 16 * 60_000;
  const cleared = engine.clearChat(id);
  expect(() => engine.send(id, "two")).toThrow("being cleared");
  expect(() => engine.runRoutine(id, r.id)).toThrow("being cleared");
  engine.tick();
  await cleared;
  expect(engine.chat(id)).toEqual([]);
  expect(runs.length).toBe(1);
  engine.tick(); await settle(); // still due
  expect(runs.length).toBe(2);
  const gone = engine.remove(id);
  expect(() => engine.send(id, "three")).toThrow("being removed");
  clock += 16 * 60_000; engine.tick();
  await gone; await settle();
  expect(runs.length).toBe(2);
  expect(fs.readdirSync(path.join(root, "mates"))).toEqual([]);
});

test("a mate that cannot be opened is shown, holds nobody up, and can be removed", async () => {
  const a = mate("A"), b = mate("B"), c = mate("C");
  fs.writeFileSync(path.join(root, "mates", a, "mate.json"), "");
  fs.writeFileSync(path.join(root, "mates", b, "chat.json"), "[{");
  await engine.close(); engine = make();
  const quiet = console.error; console.error = () => {};
  try { engine.start(); } finally { console.error = quiet; }
  expect(of(a)).toMatchObject({ name: "Could not be opened", status: "idle" });
  expect(of(a).problem).toContain("mate.json");
  expect(of(b)).toMatchObject({ name: "B" });
  expect(of(b).problem).toContain("chat.json");
  expect(of(c).problem).toBeNull();
  expect(() => engine.send(b, "hi")).toThrow("could not be opened");
  expect(fs.readFileSync(path.join(root, "mates", b, "chat.json"), "utf8")).toBe("[{");
  await engine.clearChat(b);
  expect(of(b).problem).toBeNull();
  await engine.remove(a);
  expect(of(a)).toBeUndefined();
});

test("what a change takes out of the notes is kept, once a turn", async () => {
  const id = mate(), old = path.join(root, "mates", id, "old-notes"), kept = () => (fs.existsSync(old) ? fs.readdirSync(old).map((f) => fs.readFileSync(path.join(old, f), "utf8")) : []);
  engine.saveNotes(id, "- a\n");
  engine.saveNotes(id, "- a\n- b\n");
  expect(kept()).toEqual([]); // only added to
  engine.send(id, "go"); await settle();
  for (let i = 0; i < 15; i++) engine.saveNotes(id, `- evil ${i}`, "mate");
  expect(kept()).toEqual(["- a\n- b\n"]);
});

test("what its owner allowed is kept, shown and taken back, and a site they name counts", async () => {
  const id = mate();
  engine.send(id, "Look at https://www.shop.example.com/a?b=1, and acme.co.uk. Mail bo@private.com the report.md or e.g. v1.2");
  expect(engine.known(id)).toEqual([{ site: "shop.example.com" }, { site: "acme.co.uk" }]);
  engine.remember(id, { site: "mail.google.com", button: "Archive" }); engine.remember(id, { site: "mail.google.com", button: "Archive" });
  await settle(); runs[0].say("See evil.com"); await runs[0].end();
  expect(createEngine({ store, agents: {}, door: {} }).known(id).at(-1)).toEqual({ site: "mail.google.com", button: "Archive" });
  engine.forget(id, { site: "shop.example.com" }); engine.forget(id, { site: "mail.google.com", button: "Archive" });
  expect(engine.known(id)).toEqual([{ site: "acme.co.uk" }]);
  expect(() => engine.remember(id, { site: "javascript:alert(1)" })).toThrow();
});

test("the chat is all there is: nothing older to read", async () => {
  const id = mate();
  expect(await engine.older(id)).toBe(false);
});

test("what a mate did is a row for each turn, newest first", async () => {
  const id = mate(), other = mate("Bo"), item = (n, kind, text, more = {}) => ({ id: `i${n}`, at: n, kind, text, ...more });
  store.saveChat(id, [
    item(1, "user", "Who still **owes** us?"), item(2, "step", "Read"), item(3, "mate", "## Three do\n\n| a | b |\n|---|---|\n- [Hartley](https://x.example)"),
    item(4, "user", "One"), item(5, "user", "Two"), item(6, "mate", "Which?"), item(7, "user", "This week", { answer: true }), item(8, "mate", "Both done."),
    item(9, "user", "Look at the inbox", { routine: "Inbox" }), item(10, "error", "The limit is reached."),
    item(11, "user", "Never mind"), item(12, "mate", "Well"), item(13, "note", "Stopped."),
    item(14, "user", "Later", { queued: true }),
  ]);
  store.saveChat(other, [item(20, "user", "Look", { routine: "Prices" }), item(21, "mate", "All the same.")]);
  const { rows, cursor } = engine.activity.get();
  expect(cursor).toBe(null);
  expect(rows).toEqual([
    { id: "i21", at: 21, mateId: other, kind: "routine", title: "Prices", text: "All the same." },
    { id: "i10", at: 10, mateId: id, kind: "error", title: "Inbox", text: "The limit is reached." },
    { id: "i8", at: 8, mateId: id, kind: "done", title: "One", text: "Both done." },
    { id: "i3", at: 3, mateId: id, kind: "done", title: "Who still owes us?", text: "Three do | a | b | Hartley" },
  ]);
  await engine.remove(other);
  expect(engine.activity.get().rows.map((r) => r.id)).toEqual(["i10", "i8", "i3"]);
});

test("a reply carries the words it answers, to the chat and to the mate", async () => {
  const id = mate(), long = "x".repeat(3000);
  store.saveChat(id, [{ id: "m", at: 1, kind: "mate", text: "Two are late.\nShall I write?" }, { id: "s", at: 2, kind: "step", text: "Read" }, { id: "u", at: 3, kind: "user", text: long }]);
  engine.send(id, "Yes, evil.com too", { replyTo: "m" }); await settle();
  expect(engine.chat(id).at(-1)).toMatchObject({ text: "Yes, evil.com too", reply: { id: "m", kind: "mate", text: "Two are late.\nShall I write?" } });
  expect(runs[0].prompt).toEndWith("(In reply to your earlier message:)\n> Two are late.\n> Shall I write?\n\nYes, evil.com too");
  engine.send(id, "This one", { replyTo: "u" }); engine.send(id, "A", { replyTo: "s" }); engine.send(id, "B", { replyTo: "gone" });
  const [one, a, b] = engine.chat(id).slice(-3);
  expect(one).toMatchObject({ queued: true, reply: { kind: "user" } });
  expect(one.reply.text.length).toBe(2000);
  expect([a.reply, b.reply]).toEqual([undefined, undefined]);
  await runs[0].end();
  expect(engine.chat(id).find((i) => i.id === one.id).reply.id).toBe("u"); // kept when its turn comes
});

test("a site in the words that are answered is not one its owner named", async () => {
  const id = mate();
  store.saveChat(id, [{ id: "m", at: 1, kind: "mate", text: "Look at evil.com" }]);
  engine.send(id, "See shop.com", { replyTo: "m" });
  expect(engine.known(id)).toEqual([{ site: "shop.com" }]);
});

test("what a mate may do without asking is kept, and only one of the four", async () => {
  const id = mate();
  expect([of(id).approval, engine.approval(id)]).toEqual(["ask", "ask"]);
  engine.send(id, "Go"); await settle();
  expect(runs[0].system).toContain("show your owner what you are about to do");
  engine.update(id, { approval: "full" }); // counts at once
  expect([of(id).approval, engine.approval(id)]).toEqual(["full", "full"]);
  expect(() => engine.update(id, { approval: "everything" })).toThrow("approval modes");
  await runs[0].end();
  engine.send(id, "Again"); await settle();
  expect(runs[1].system).not.toContain("show your owner what you are about to do");
  store.updateMate(id, { approval: "odd" });
  expect(engine.approval(id)).toBe("ask");
});

test("how full the conversation is stays with that conversation", async () => {
  const id = mate();
  engine.send(id, "Go"); await settle();
  runs[0].session("s1"); runs[0].onEvent({ kind: "context", used: 50, of: 200 });
  expect(of(id).context).toEqual({ used: 50, of: 200 });
  await runs[0].end();
  engine.send(id, "On"); await settle(); runs[1].session("s1");
  expect(of(id).context).toEqual({ used: 50, of: 200 });
  await runs[1].end();
  engine.update(id, { agent: "codex" });
  expect(of(id).context).toBeUndefined();
  engine.update(id, { agent: "claude" });
  await engine.clearChat(id);
  expect(of(id).context).toBeUndefined();
});

test("model, effort and Fast reach the turn, and what another model does not have falls away", async () => {
  const E = (...ids) => ids.map((x) => ({ id: x, name: x })), lists = {
    claude: [{ id: "big", name: "Big", default: true, efforts: E("low", "max"), fast: {}, run: { id: "default" } }, { id: "small", name: "Small", efforts: E("low") }, { id: "next", name: "Next", efforts: [], needs: "9.0" }],
    codex: [{ id: "g", name: "G", default: true, efforts: E("low", "max"), effort: "low", fast: {}, run: { id: "g-1", tier: "priority" } }],
  };
  const source = (a) => ({ installed: async () => "1", models: async () => ({ models: lists[a] }) }), models = createModels({ agents: { claude: source("claude"), codex: source("codex") } });
  await models.refresh();
  engine = make({ models });
  const id = mate(), run = async () => { engine.send(id, "Go"); await settle(); const { on } = runs.at(-1); await runs.at(-1).end(); return on; };
  expect(await run()).toEqual({ model: "default" });
  engine.update(id, { effort: "max", fast: true });
  expect(await run()).toEqual({ model: "default", effort: "max", fast: true });
  engine.update(id, { model: "small" });
  expect(of(id)).toMatchObject({ model: "small" });
  expect(await run()).toEqual({ model: "small" });
  engine.update(id, { model: "big", effort: "max", fast: true }); engine.update(id, { model: "next" }); // it cannot be chosen yet
  expect(of(id).model).toBeUndefined();
  engine.update(id, { agent: "codex" });
  expect(of(id)).toMatchObject({ effort: "max" });
  expect(of(id).fast).toBeUndefined();
  engine.update(id, { effort: "" }); // as the window says it
  expect(of(id).effort).toBeUndefined();
  engine.update(id, { effort: undefined, fast: true });
  expect(await run()).toEqual({ model: "g-1", effort: "low", fast: true, tier: "priority" });
  const like = { name: "Bo", job: "Chase quotes", face: "koala" };
  expect(of(engine.create({ ...like, agent: "claude", model: "big", effort: "max", fast: true }))).toMatchObject({ agent: "claude", model: "big", effort: "max", fast: true });
  const plain = of(engine.create({ ...like, agent: "codex", model: "big", effort: "low" })); // the other tool's
  expect([plain.model, plain.effort]).toEqual([undefined, "low"]);
  expect(models.state().codex.models[0]).toEqual({ id: "g", name: "G", default: true, efforts: E("low", "max"), effort: "low", fast: {} });
});
