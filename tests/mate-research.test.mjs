import { afterEach, expect, spyOn, test } from "bun:test";
import { ExaError, exaEnabled, exaSearch, isWalled } from "../apps/agents/flue/src/exa.ts";
import { RESEARCH_TOOLS, TURN_WEB_BUDGET, formatPassages, webBudget, webTools } from "../apps/agents/flue/src/web-tools.ts";
import { clip, stepLabel } from "../apps/agents/flue/src/step-label.ts";
import { recordEvent, stepsFor } from "../apps/agents/flue/src/steps.ts";

// A mate's research: web_search through Exa when
// its key is set, one budget of searches and page reads for the mate and
// its helpers, and the steps Flue records for the lanes.

const realFetch = globalThis.fetch;
const env = { EXA_API_KEY: process.env.EXA_API_KEY, TINYFISH_API_KEY: process.env.TINYFISH_API_KEY };

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** Answers every request with `status` and `body`, keeping what was asked. */
function answer(status, body) {
  const seen = [];
  globalThis.fetch = async (input, init) => {
    seen.push({ url: String(input), init, body: init?.body ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return seen;
}

const quiet = () => spyOn(console, "log").mockImplementation(() => {});
const run = (tool, data) => tool.run({ data, signal: undefined });

test("an Exa search asks for the passages that bear on the query, and reports what it cost", async () => {
  process.env.EXA_API_KEY = "exa-test-key";
  const log = quiet();
  const seen = answer(200, {
    results: [
      { title: "Acme raises $10M", url: "https://techcrunch.com/acme", publishedDate: "2026-10-02T09:00:00.000Z", highlights: ["Acme said on Thursday", "it raised  $10M"] },
      { title: null, url: "https://acme.com/" },
      { title: "Twice", url: "https://techcrunch.com/acme" },
      { title: "No address" },
    ],
    costDollars: { total: 0.013 },
  });
  const found = await exaSearch("Acme funding round", { category: "news", includeDomains: ["techcrunch.com"] });
  expect(seen[0].url).toBe("https://api.exa.ai/search");
  expect(seen[0].init.headers["x-api-key"]).toBe("exa-test-key");
  expect(seen[0].body).toMatchObject({
    query: "Acme funding round",
    category: "news",
    includeDomains: ["techcrunch.com"],
    contents: { highlights: { query: "Acme funding round" } },
  });
  // One row per page, the passages joined, the day it was published.
  expect(found.results).toEqual([
    { title: "Acme raises $10M", url: "https://techcrunch.com/acme", snippet: "Acme said on Thursday ... it raised $10M", date: "2026-10-02" },
    { title: "https://acme.com/", url: "https://acme.com/", snippet: "" },
  ]);
  expect(found.costUsd).toBe(0.013);
  log.mockRestore();
});

test("an Exa failure says why in words the model can pass on", async () => {
  process.env.EXA_API_KEY = "exa-test-key";
  const log = quiet();
  answer(402, { error: "no credits" });
  await expect(exaSearch("anything")).rejects.toThrow("Web search is out of credit");
  answer(429, {});
  await expect(exaSearch("anything")).rejects.toBeInstanceOf(ExaError);
  delete process.env.EXA_API_KEY;
  expect(exaEnabled()).toBe(false);
  await expect(exaSearch("anything")).rejects.toThrow("no Exa key");
  log.mockRestore();
});

test("results read as rank, title, date, link and passages, with a login wall marked", () => {
  const text = formatPassages("q", [
    { title: "Jane Doe", url: "https://www.linkedin.com/in/janedoe", snippet: "Founder at Acme", date: "2026-01-05" },
    { title: "Acme", url: "https://acme.com/about", snippet: "" },
  ]);
  expect(text).toBe(
    [
      "1. Jane Doe (2026-01-05)",
      "   https://www.linkedin.com/in/janedoe  [behind a login: web_fetch cannot read it]",
      "   Founder at Acme",
      "2. Acme",
      "   https://acme.com/about",
    ].join("\n"),
  );
  expect(formatPassages("q", [])).toContain('No results for "q"');
  expect(isWalled("https://x.com/someone")).toBe(true);
  expect(isWalled("https://notlinkedin.com/x")).toBe(false);
});

test("the keys decide the tools: Exa searches, TinyFish reads and does tasks", () => {
  const args = { record: () => {}, gate: async () => null };
  delete process.env.EXA_API_KEY;
  delete process.env.TINYFISH_API_KEY;
  expect(webTools(args)).toEqual([]);

  process.env.TINYFISH_API_KEY = "tf";
  const tiny = webTools(args);
  expect(tiny.map((tool) => tool.name)).toEqual(["web_search", "web_fetch", "web_task"]);
  // TinyFish's search has no categories.
  expect(tiny[0].description).not.toContain("category");

  process.env.EXA_API_KEY = "exa";
  const both = webTools(args);
  expect(both.map((tool) => tool.name)).toEqual(["web_search", "web_fetch", "web_task"]);
  expect(both[0].description).toContain("passages");

  delete process.env.TINYFISH_API_KEY;
  expect(webTools(args).map((tool) => tool.name)).toEqual(["web_search"]);

  // A helper gets the two that look things up, never the one that acts.
  expect(both.filter((tool) => RESEARCH_TOOLS.has(tool.name)).map((tool) => tool.name)).toEqual(["web_search", "web_fetch"]);
});

test("a search through Exa is recorded with Exa's own cost, and counts against the turn", async () => {
  process.env.EXA_API_KEY = "exa";
  delete process.env.TINYFISH_API_KEY;
  const log = quiet();
  answer(200, { results: [{ title: "A", url: "https://a.com/" }], costDollars: { total: 0.007 } });
  const calls = [];
  const budget = webBudget({ searches: 2, pages: 5 });
  const [search] = webTools({ record: (call) => calls.push(call), gate: async () => null, budget });

  expect((await run(search, { query: "first" })).output).toContain("1. A");
  expect(calls).toEqual([{ provider: "exa", siteKey: "mates.web_search", model: "search", unit: "requests", quantity: 1, costUsd: 0.007, costIsProviderReported: true }]);

  // Running low is said under the results; out, the search is not made at all.
  expect((await run(search, { query: "second" })).output).toContain("(0 searches left this turn)");
  expect((await run(search, { query: "third" })).output).toBe("No searches left this turn. Answer with what you have, and say what you could not check.");
  expect(calls).toHaveLength(2);

  // A new turn has everything again.
  budget.reset();
  expect(budget.left("searches")).toBe(2);
  log.mockRestore();
});

test("page reads share the turn's budget: what is left is read, the rest is said", async () => {
  process.env.TINYFISH_API_KEY = "tf";
  delete process.env.EXA_API_KEY;
  const log = quiet();
  const seen = answer(200, { results: [{ url: "https://a.com/", final_url: "https://a.com/", title: "A", text: "alpha" }] });
  const budget = webBudget({ searches: 5, pages: 1 });
  const fetchTool = webTools({ record: () => {}, gate: async () => null, budget }).find((tool) => tool.name === "web_fetch");

  const first = await run(fetchTool, { urls: ["https://a.com/", "https://b.com/"] });
  expect(seen).toHaveLength(1);
  expect(first.output).toContain("alpha");
  expect(first.output).toContain("(Not read: 1 more, the turn's page reads ran out.)");

  const second = await run(fetchTool, { urls: ["https://c.com/"] });
  expect(seen).toHaveLength(1);
  expect(second.output).toContain("No page reads left this turn");
  expect(TURN_WEB_BUDGET).toEqual({ searches: 40, pages: 40 });
  log.mockRestore();
});

test("the log names a task's site, never its address: a link may carry a sign-in", async () => {
  process.env.TINYFISH_API_KEY = "tf";
  delete process.env.EXA_API_KEY;
  const log = quiet();
  answer(401, {});
  const task = webTools({ record: () => {}, gate: async () => null }).find((tool) => tool.name === "web_task");
  await run(task, { goal: "Read the invoice", url: "https://shop.com/reset?token=s3cret", why: "it needs clicking" }).catch(() => {});
  const said = JSON.stringify(log.mock.calls);
  expect(said).toContain("shop.com");
  expect(said).not.toContain("s3cret");
  log.mockRestore();
});

test("a step reads as its search, its page, or its first words", () => {
  expect(stepLabel("web_search", { query: "Acme funding round" })).toBe("Acme funding round");
  expect(stepLabel("web_fetch", { url: "https://www.acme.com/about/team" })).toBe("acme.com/about/team");
  expect(stepLabel("web_fetch", { url: "https://example.com/" })).toBe("example.com");
  expect(stepLabel("browser_type", { ref: "", text: "hello there" })).toBe("hello there");
  expect(stepLabel("clock", {})).toBe("clock");
  expect(clip("abcdef", 4)).toBe("abc…");
});

test("the runtime's events are kept as steps: the lead's calls, each helper, and each helper's own calls", async () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 15, 12, 0, s)).toISOString();
  const id = `mate_${Math.random().toString(36).slice(2)}`;
  // The lead hands out a task; the helper searches; both end.
  recordEvent({ type: "tool_start", toolName: "clock", toolCallId: "c1", args: {}, timestamp: at(0) }, id);
  recordEvent({ type: "tool", toolName: "clock", toolCallId: "c1", isError: false, durationMs: 40, timestamp: at(5) }, id);
  recordEvent({ type: "tool_start", toolName: "task", toolCallId: "t1", args: { agent: "helper" }, timestamp: at(1) }, id);
  recordEvent({ type: "task_start", taskId: "k1", agent: "helper", toolCallId: "t1", prompt: "\n  Check Acme's funding round.\nUse primary sources.", timestamp: at(1) }, id);
  recordEvent({ type: "tool_start", toolName: "web_search", toolCallId: "s1", taskId: "k1", args: { query: "Acme funding" }, timestamp: at(2) }, id);
  recordEvent({ type: "tool", toolName: "web_search", toolCallId: "s1", taskId: "k1", isError: true, timestamp: at(4) }, id);
  recordEvent({ type: "task", taskId: "k1", agent: "helper", isError: false, result: "Raised $10M in October.\n\nSources: ...", durationMs: 6000, timestamp: at(9) }, id);
  recordEvent({ type: "tool", toolName: "task", toolCallId: "t1", isError: false, timestamp: at(9) }, id);
  // Recording is fire-and-forget; in memory it lands within the tick.
  await new Promise((resolve) => setTimeout(resolve, 5));

  const steps = await stepsFor(id);
  expect(steps.map((s) => s.id)).toEqual(["tool:c1", "task:k1", "tool:s1"]);
  // A tool's end is its start plus how long it ran, not when its batch was published.
  expect(steps[0]).toMatchObject({ kind: "tool", name: "clock", taskId: null, toolCallId: "c1", startedAt: at(0), endedAt: new Date(Date.parse(at(0)) + 40).toISOString() });
  // The task: named for its briefing's first line, tied to the lead's call, with the line it handed back.
  expect(steps[1]).toMatchObject({ kind: "task", name: "helper", label: "Check Acme's funding round.", taskId: "k1", toolCallId: "t1", endedAt: at(7), isError: false, summary: "Raised $10M in October." });
  // The helper's own call, inside the task; without a duration it ends when the event says.
  expect(steps[2]).toMatchObject({ kind: "tool", name: "web_search", label: "Acme funding", taskId: "k1", endedAt: at(4), isError: true });
  // Another instance's steps are not this one's.
  expect(await stepsFor("someone_else")).toEqual([]);
});
