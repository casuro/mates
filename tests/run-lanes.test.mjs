import { expect, test } from "bun:test";
import { countWork, kindOf, lanesForTurn, runFacts } from "../apps/web/src/lib/run-lanes.ts";

// A reply's recorded steps as Agent Lanes: the
// lead on the first lane, one lane per helper it launched in that reply.

const t = (s) => new Date(Date.UTC(2026, 10, 15, 12, 0, 0) + s * 1000).toISOString();
const step = (over) => ({ id: "x", taskId: null, kind: "tool", name: "web_search", label: "q", toolCallId: null, startedAt: t(0), endedAt: t(1), isError: false, summary: null, ...over });

test("a tool draws as a search, a read or an action by its name", () => {
  expect(kindOf("web_search")).toBe("search");
  expect(kindOf("web_fetch")).toBe("read");
  expect(kindOf("browser_look")).toBe("read");
  expect(kindOf("mcp__gmail__search_threads")).toBe("search");
  expect(kindOf("mcp__notion__get_page")).toBe("read");
  // Anything that does something rather than reads.
  expect(kindOf("browser_click")).toBe("act");
  expect(kindOf("web_task")).toBe("act");
  expect(kindOf("something_new")).toBe("act");
});

test("a reply's helpers become lanes beside the lead, timed from the reply's first step", () => {
  const steps = [
    step({ id: "tool:a", name: "clock", label: "clock", toolCallId: "a", startedAt: t(0), endedAt: t(2) }),
    step({ id: "task:1", kind: "task", name: "helper", label: "Check the funding", taskId: "1", toolCallId: "t1", startedAt: t(3), endedAt: t(10), summary: "No round found" }),
    step({ id: "task:2", kind: "task", name: "helper", label: "Research the founder", taskId: "2", toolCallId: "t2", startedAt: t(3), endedAt: null }),
    step({ id: "tool:s1", taskId: "1", name: "web_search", label: "Acme funding", toolCallId: "s1", startedAt: t(4), endedAt: t(6) }),
    // Another reply's helper, in the same conversation: not this run's.
    step({ id: "task:other", kind: "task", name: "helper", label: "Another reply", taskId: "9", toolCallId: "zz", startedAt: t(50) }),
  ];
  const run = lanesForTurn(steps, { taskCallIds: ["t1", "t2"], leadCallIds: ["a"], running: true }, Date.parse(t(12)), "Jules");
  expect(run.lanes.map((lane) => lane.name)).toEqual(["Jules", "Check the funding", "Research the founder"]);
  expect(run.elapsed).toBe(12);
  // The lead's own call, then its thinking up to the hand-off; it waits while helpers run.
  expect(run.lanes[0].steps).toEqual([
    { tool: "read", label: "clock", start: 0, end: 2 },
    { tool: "think", label: "Hand out 2 tasks", start: 2, end: 3 },
  ]);
  // A helper's model time around its searches is thinking, from hand-off to its answer.
  expect(run.lanes[1].steps).toEqual([
    { tool: "think", label: "Read the briefing", start: 3, end: 4 },
    { tool: "search", label: "Acme funding", start: 4, end: 6 },
    { tool: "write", label: "Write up", start: 6, end: 10 },
  ]);
  expect(run.lanes[1].summary).toBe("No round found");
  // A helper still running, with no step yet, works until now.
  expect(run.lanes[2].steps).toEqual([{ tool: "think", label: "Working", start: 3, end: 12 }]);
});

test("a reply that launched no recorded helper has no lanes", () => {
  const steps = [step({ id: "tool:a", toolCallId: "a" })];
  expect(lanesForTurn(steps, { taskCallIds: ["none"], leadCallIds: ["a"], running: true }, Date.parse(t(5)))).toBeNull();
  expect(lanesForTurn([], { taskCallIds: [], leadCallIds: [], running: false }, Date.parse(t(5)))).toBeNull();
});

test("rounds: the lead hands out, weighs what came back, and thinks on while the reply runs", () => {
  const steps = [
    step({ id: "task:1", kind: "task", name: "helper", label: "First", taskId: "1", toolCallId: "t1", startedAt: t(3), endedAt: t(10) }),
    step({ id: "task:2", kind: "task", name: "helper", label: "Second", taskId: "2", toolCallId: "t2", startedAt: t(20), endedAt: t(30) }),
    // The lead reads a page itself after the second round.
    step({ id: "tool:f", name: "web_fetch", label: "example.com", toolCallId: "f", startedAt: t(32), endedAt: t(34) }),
  ];
  const turn = { taskCallIds: ["t1", "t2"], leadCallIds: ["f"] };
  // Still running at 46 s: the run's clock starts at its first step (3 s in), and the last stretch is open.
  const live = lanesForTurn(steps, { ...turn, running: true }, Date.parse(t(46)));
  expect(live.elapsed).toBe(43);
  expect(live.lanes[0].name).toBe("Lead");
  expect(live.lanes[0].steps.map((s) => [s.tool, s.label, s.start, s.end])).toEqual([
    ["think", "Hand out 1 task", 7, 17],
    ["think", "Weigh what came back", 27, 29],
    ["read", "example.com", 29, 31],
    ["think", "Thinking", 31, 43],
  ]);
});

test("a finished reply ends with its last recorded step, however long ago that was", () => {
  const steps = [
    step({ id: "task:1", kind: "task", name: "helper", label: "First", taskId: "1", toolCallId: "t1", startedAt: t(0), endedAt: t(10), summary: "Found it" }),
    // A helper whose end was never recorded (the turn was stopped): it ends with the run.
    step({ id: "task:2", kind: "task", name: "helper", label: "Second", taskId: "2", toolCallId: "t2", startedAt: t(0), endedAt: null }),
    step({ id: "tool:s", taskId: "2", name: "web_search", label: "q", toolCallId: "s", startedAt: t(2), endedAt: t(4) }),
  ];
  // Read a day later: the run is still ten seconds long.
  const run = lanesForTurn(steps, { taskCallIds: ["t1", "t2"], leadCallIds: [], running: false }, Date.parse(t(86_400)));
  expect(run.elapsed).toBe(10);
  expect(run.lanes[0].steps).toEqual([]);
  expect(run.lanes[2].steps.at(-1)).toEqual({ tool: "think", label: "Think", start: 4, end: 10 });
});

test("a run in a line: how long, how many helpers, and what they looked at", () => {
  const lanes = [{ id: "lead", name: "Lead", steps: [] }, { id: "task:1", name: "A", steps: [] }, { id: "task:2", name: "B", steps: [] }];
  const counts = countWork(["web_search", "web_fetch", "web_search", "web_search", "read", "grep", "read", "bash"]);
  expect(counts).toEqual({ searches: 3, pages: 1, files: 3 });
  expect(runFacts({ lanes, elapsed: 83, counts }, false)).toBe("Done in 1:23 · 2 helpers · 3 searches · 1 page · 3 files");
  expect(runFacts({ lanes: lanes.slice(0, 2), elapsed: 5, counts }, true)).toBe("Working 0:05 · 1 helper · 3 searches · 1 page · 3 files");
  // A reviewer that only read the project: its files, and no web pages it never opened.
  const review = countWork(["read", "read", "glob", "grep"]);
  expect(runFacts({ lanes: lanes.slice(0, 2), elapsed: 87, counts: review }, false, { one: "agent", many: "agents" })).toBe("Done in 1:27 · 1 agent · 4 files");
  expect(runFacts({ lanes: lanes.slice(0, 2), elapsed: 3, counts: countWork([]) }, false)).toBe("Done in 0:03 · 1 helper");
});
