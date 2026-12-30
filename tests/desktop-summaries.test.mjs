import { beforeEach, expect, test } from "bun:test";
import { createSummaries } from "../apps/desktop/electron/summaries.cjs";
import { createModels } from "../apps/desktop/electron/models.cjs";

const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms));
let runs, kept, ok, quick;
const agent = (name) => ({ run(o) { const r = { name, ...o, stopped: false, end: (e) => o.onEvent({ kind: "done", ...e }), says(text) { o.onEvent({ kind: "text", text }); r.end(); } }; runs.push(r); return { stop() { r.stopped = true; r.end({ stopped: true }); } }; } });
const make = (more = {}) => createSummaries({ agents: { claude: agent("claude"), codex: agent("codex") }, models: { quick: async (a) => quick[a] }, ready: (a) => ok[a], keep: { read: () => kept, write: (all) => { kept = JSON.parse(JSON.stringify(all)); } }, wait: 40, ...more });
beforeEach(() => { runs = []; kept = {}; ok = { claude: true, codex: true }; quick = { claude: { model: "little", effort: "low" }, codex: { model: "slim" } }; });

const items = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ id: `i${from + i}`, at: from + i, kind: (from + i) % 2 ? "user" : "mate", text: `#${from + i}# ${"x".repeat(2000)}` }));
const what = (n = 40, more = {}) => ({ items: items(n), first: true, name: "Ada", agent: "claude", ...more });
const LEFT = "[Earlier messages are left out.]";

test("what fits is told at once, and nobody is asked", async () => {
  const s = make(), few = what(5);
  s.prepare("a", few);
  expect(await s.tell("a", few)).toContain("#1#"); expect(runs).toEqual([]);
  expect(await s.tell("a", { ...few, items: [] })).toBe("");
});

test("begun at the pick, by the mate's own agent, with nothing to act with, and ready when the message is sent", async () => {
  const s = make({ wait: 5000 });
  s.prepare("a", what()); await settle();
  expect(runs.length).toBe(1);
  expect(runs[0]).toMatchObject({ name: "claude", on: { model: "little", effort: "low" } });
  expect(runs[0].tools).toBeUndefined(); expect(runs[0].session).toBeUndefined();
  expect(runs[0].prompt).toContain("Owner: #1#"); expect(runs[0].prompt).not.toContain("#40#"); // that one is told word for word
  const told = s.tell("a", what());
  await settle(); expect(runs.length).toBe(1); // the one under way is waited for
  runs[0].says("They want quotes.");
  expect(await told).toContain("\n  They want quotes.");
  expect(await told).not.toContain(LEFT);
  expect(await s.tell("a", what())).toBe(await told); expect(runs.length).toBe(1);
});

test("picked back again it is dropped, and picked once more it begins anew", async () => {
  const s = make();
  s.prepare("a", what()); await settle();
  s.prepare("a", { ...what(), items: [] });
  expect(runs[0].stopped).toBe(true); expect(kept).toEqual({});
  s.prepare("a", what()); await settle(); runs[1].says("S"); await settle();
  expect(kept.a).toMatchObject([{ from: null, text: "S" }]);
});

test("late: the message goes without it, and it is there for the next switch", async () => {
  const s = make(), told = await s.tell("a", what());
  expect(told).toContain(LEFT); expect(told).toContain("What your owner asked for first:\n\nOwner: #1#"); expect(told).toContain("#40#");
  runs[0].says("Later."); await settle();
  expect(await s.tell("a", what())).toContain("Later."); expect(runs.length).toBe(1);
});

test("the other agent writes it where the first is not ready, or fails", async () => {
  ok.claude = false;
  let s = make({ wait: 5000 }), told = s.tell("a", what()); await settle();
  expect(runs.map((r) => r.name)).toEqual(["codex"]); runs[0].says("C"); expect(await told).toContain("\n  C\n");
  ok.claude = true; runs = []; kept = {}; s = make({ wait: 5000 }); told = s.tell("a", what()); await settle();
  runs[0].end({ error: "You've hit your limit. Resets 6pm." }); await settle();
  expect(runs.map((r) => r.name)).toEqual(["claude", "codex"]); runs[1].says("D"); expect(await told).toContain("\n  D\n");
});

test("nobody ready, or all of them failing, is told at once and not tried again for the same message", async () => {
  ok = {};
  const s = make({ wait: 5000 });
  expect(await s.tell("a", what())).toContain(LEFT); expect(runs).toEqual([]);
  ok = { claude: true, codex: true };
  s.prepare("a", what()); await settle(); runs[0].end({ error: "x" }); await settle(); runs[1].end({}); await settle(); // an empty answer is none
  expect(await s.tell("a", what())).toContain(LEFT); expect(runs.length).toBe(2);
  void s.tell("a", what(42)); await settle(); expect(runs.length).toBe(3);
  s.close();
});

test("a second switch sums up the first summary and what is new", async () => {
  const s = make({ wait: 5000 });
  s.prepare("a", what()); await settle(); runs[0].says("Up to there."); await settle();
  const to = kept.a[0].to, told = s.tell("a", what(80)); await settle();
  expect(runs[1].prompt).toContain("Up to there."); expect(runs[1].prompt).not.toContain(`#${to}#`); expect(runs[1].prompt).toContain(`#${to + 1}#`);
  runs[1].says("Up to here."); await told;
  expect(kept.a).toMatchObject([{ from: null, text: "Up to here." }]);
  // A side that had the chat needs one of what it missed alone, and the other stays.
  const missed = { ...what(), items: items(40, 41), first: false }, part = s.tell("a", missed); await settle();
  expect(runs[2].prompt).not.toContain("Up to here."); runs[2].says("Missed."); expect(await part).toContain("Missed.");
  expect(kept.a.map((x) => x.text)).toEqual(["Up to here.", "Missed."]);
});

test("a message sent while an older one is written waits for that and has the rest added", async () => {
  const s = make({ wait: 5000 });
  s.prepare("a", what(40)); await settle();
  const told = s.tell("a", what(60)); await settle(); expect(runs.length).toBe(1);
  runs[0].says("One."); await settle(); expect(runs[1].prompt).toContain("One."); runs[1].says("Two."); expect(await told).toContain("Two.");
});

test("stopped, cleared and closed: nothing is waited for, kept or left running", async () => {
  const s = make({ wait: 5000 }), stop = new AbortController();
  const told = s.tell("a", what(), stop.signal); await settle(); stop.abort(); expect(await told).toContain(LEFT);
  s.forget("a"); expect(runs[0].stopped).toBe(true);
  s.prepare("a", what()); await settle(); runs[1].says("S"); await settle(); expect(kept.a.length).toBe(1);
  s.forget("a"); expect(kept).toEqual({});
  const last = s.tell("b", what()); await settle(); s.close(); expect(await last).toContain(LEFT); expect(runs[2].stopped).toBe(true); expect(kept).toEqual({});
});

test("one that hangs is ended", async () => {
  const s = make({ longest: 20 });
  s.prepare("a", what()); await settle(30); expect(runs[0].stopped).toBe(true); expect(runs[1].name).toBe("codex"); s.close();
});

test("a small fast model is known by the tool's own words, and the default stands in", async () => {
  const row = (id, about, more = {}) => ({ id, name: id, efforts: [{ id: "low" }], run: { about }, ...more }), list = (rows) => createModels({ agents: { claude: { installed: async () => "1", models: async () => ({ models: rows }) } } });
  const big = row("big", "For complex work and everyday tasks", { default: true, run: { id: "default", about: "x" } });
  expect(await list([big, row("mid", "Most efficient for simpler tasks"), row("new", "Fastest for quick answers", { needs: "9" }), row("little", "Fastest for quick answers", { efforts: [] })]).quick("claude")).toEqual({ model: "little" });
  expect(await list([big, row("mid", "Most efficient for simpler tasks")]).quick("claude")).toEqual({ model: "mid", effort: "low" });
  expect(await list([big]).quick("claude")).toEqual({ model: "default", effort: "low" });
  expect(await list([]).quick("claude")).toEqual({});
});
