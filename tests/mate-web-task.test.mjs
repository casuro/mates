import { afterEach, expect, spyOn, test } from "bun:test";
import { AGENT_USD_PER_STEP, DEFAULT_MAX_STEPS, runTask } from "../apps/agents/flue/src/tinyfish.ts";
import { formatTask, webTools } from "../apps/agents/flue/src/web-tools.ts";
import { stepTitle } from "../apps/agents/flue/src/channels/slack.ts";
import { creditsOf } from "../apps/agents/flue/src/credits.ts";
import { MICROS_PER_CREDIT } from "../apps/web/convex/billing/credits.ts";

// Product events (analytics/events.ts) are scheduled beside the work; these tests do not read them.
const scheduler = { runAfter: async () => {}, runAt: async () => {} };

// A mate's web_task: a goal handed to TinyFish's Agent, run async and read
// until it ends, capped in steps and time, gated on credits before it
// starts and recorded on the ledger after.

const KEY = "tf-test-key";
const realFetch = globalThis.fetch;
const env = process.env.TINYFISH_API_KEY;

afterEach(() => {
  globalThis.fetch = realFetch;
  if (env === undefined) delete process.env.TINYFISH_API_KEY;
  else process.env.TINYFISH_API_KEY = env;
});

const quiet = () => spyOn(console, "log").mockImplementation(() => {});
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** An event stream: each event as one `data:` block, then the stream ends (or, held, stays open until aborted, as fetch's does). */
function sse(events, { hold = false, signal } = {}) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        if (!hold) controller.close();
        else signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * A TinyFish that answers the run's stream with `events` and each read of
 * run "r1" with the next of `reads` (the last repeats).
 */
function agent(events, reads = [], { start, hold } = {}) {
  const seen = [];
  let read = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    seen.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined, key: new Headers(init?.headers).get("X-API-Key") });
    if (url.endsWith("/automation/run-sse")) {
      if (start) return start;
      return sse(events, { hold, signal: init?.signal });
    }
    if (url.endsWith("/cancel")) return json(200, { run_id: "r1", status: "CANCELLED", cancelled_at: "now", message: null });
    return json(200, reads[Math.min(read++, reads.length - 1)]);
  };
  return seen;
}

const STARTED = { type: "STARTED", run_id: "r1" };
const progress = (n) => Array.from({ length: n }, (_, i) => ({ type: "PROGRESS", run_id: "r1", purpose: `Step ${i + 1}` }));
const steps = (n) => Array.from({ length: n }, (_, i) => ({ action: `Step ${i + 1}` }));
const finished = (status, n, extra = {}) => ({ run_id: "r1", status, num_of_steps: n, result: null, error: null, steps: steps(n + 1), ...extra });
const running = (n) => ({ run_id: "r1", status: "RUNNING", num_of_steps: null, result: null, error: null, steps: steps(n) });

test("a task streams with the answer wrapped beside the final URL, answers at COMPLETE, and is billed by TinyFish's count", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const seen = agent(
    [STARTED, ...progress(5), { type: "HEARTBEAT" }, { type: "COMPLETE", run_id: "r1", status: "COMPLETED", result: { answer: { titles: ["A", "B"] }, final_url: "https://books.toscrape.com/travel" } }],
    [running(5), finished("COMPLETED", 4)],
  );
  const schema = { type: "object", properties: { titles: { type: "array", items: { type: "string" } } } };
  const outcome = await runTask("Open Travel and list the titles", "https://books.toscrape.com", { outputSchema: schema, pollMs: 1 });

  expect(seen[0]).toMatchObject({ url: "https://agent.tinyfish.ai/v1/automation/run-sse", method: "POST", key: KEY });
  expect(seen[0].body).toEqual({
    url: "https://books.toscrape.com",
    goal: "Open Travel and list the titles",
    output_schema: { type: "object", properties: { answer: schema, final_url: { type: "string" } }, required: ["answer", "final_url"] },
    agent_config: { max_duration_seconds: 300 },
  });
  // Answered from the stream, before the run object caught up.
  expect(seen).toHaveLength(1);
  expect(outcome).toMatchObject({
    runId: "r1",
    status: "completed",
    actions: ["Step 1", "Step 2", "Step 3", "Step 4", "Step 5"],
    finalUrl: "https://books.toscrape.com/travel",
    answer: { titles: ["A", "B"] },
    error: null,
  });
  // The run object said RUNNING once more, then gave its count.
  expect(await outcome.billed).toEqual({ steps: 4, costUsd: 4 * AGENT_USD_PER_STEP });
  expect(seen.slice(1).map((s) => s.url)).toEqual([
    "https://agent.tinyfish.ai/v1/runs/r1?screenshots=none",
    "https://agent.tinyfish.ai/v1/runs/r1?screenshots=none",
  ]);
  expect(log.mock.calls.at(-1)[0]).toMatch(/^\[tinyfish\] task \d+ms 4 steps completed \$0\.064$/);
  log.mockRestore();
});

test("a run past the step cap is cancelled, and billed for the steps TinyFish counted", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const seen = agent([STARTED, ...progress(DEFAULT_MAX_STEPS + 1)], [finished("CANCELLED", 41)], { hold: true });
  const outcome = await runTask("Page through everything", "https://example.com", { pollMs: 1 });
  expect(seen.filter((s) => s.url.endsWith("/runs/r1/cancel"))).toHaveLength(1);
  expect(outcome.status).toBe("step_cap");
  expect(await outcome.billed).toEqual({ steps: 41, costUsd: 41 * AGENT_USD_PER_STEP });
  expect(formatTask(outcome)).toContain("Stopped at the 40-step cap before it finished. 41 steps");
  log.mockRestore();
});

test("a run past the time limit is cancelled too", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const seen = agent([STARTED, ...progress(1)], [finished("CANCELLED", 1)], { hold: true });
  const outcome = await runTask("Wait forever", "https://example.com", { pollMs: 1, timeoutMs: 20 });
  expect(seen.some((s) => s.url.endsWith("/cancel"))).toBe(true);
  expect(outcome.status).toBe("timeout");
  log.mockRestore();
});

test("a stopped tool call cancels its run", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const owner = new AbortController();
  const seen = agent([STARTED, ...progress(2)], [finished("CANCELLED", 3)], { hold: true });
  setTimeout(() => owner.abort(), 20);
  const outcome = await runTask("Anything at all", "https://example.com", { pollMs: 1, signal: owner.signal });
  expect(seen.filter((s) => s.url.endsWith("/cancel"))).toHaveLength(1);
  expect(outcome.status).toBe("stopped");
  expect((await outcome.billed).steps).toBe(3);
  log.mockRestore();
});

test("a dropped stream falls back to reading the run until it ends", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  agent([STARTED, ...progress(2)], [running(3), finished("COMPLETED", 3, { result: { answer: "42", final_url: "https://example.com/x" } })]);
  const outcome = await runTask("Find the answer", "https://example.com", { pollMs: 1 });
  expect(outcome).toMatchObject({ status: "completed", answer: "42", finalUrl: "https://example.com/x" });
  expect(await outcome.billed).toEqual({ steps: 3, costUsd: 3 * AGENT_USD_PER_STEP });
  log.mockRestore();
});

test("a refused start is a TinyFishError of its kind, and nothing is read after it", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  for (const [status, kind] of [[401, "auth"], [402, "balance"], [429, "rate_limit"], [500, "unavailable"], [400, "bad_request"]]) {
    const seen = agent([], [], { start: json(status, { error: { code: "X", message: "No" } }) });
    const error = await runTask("Anything at all", "https://example.com", { pollMs: 1 }).catch((e) => e);
    expect(error.kind).toBe(kind);
    expect(error.message).toContain(`HTTP ${status}: No`);
    expect(seen).toHaveLength(1);
  }
  expect(log.mock.calls.at(-1)[0]).toMatch(/^\[tinyfish\] task \d+ms error bad_request$/);
  log.mockRestore();
});

test("a failed run comes back as an outcome, a login wall named", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  agent([STARTED, ...progress(3), { type: "COMPLETE", run_id: "r1", status: "FAILED", error: "Login required", profile_hint: { reason: "auth_wall" } }], [finished("FAILED", 3)]);
  const outcome = await runTask("Open my account", "https://example.com", { pollMs: 1 });
  expect(outcome).toMatchObject({ status: "failed", error: "Login required", wall: "auth_wall" });
  const text = formatTask(outcome);
  expect(text).toContain("Failed: Login required. 3 steps");
  expect(text).toContain("It hit a login wall: do this on your computer");
  log.mockRestore();
});

test("web_task asks the gate first, says a refusal and runs nothing, and records what a run cost", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const calls = [];
  const asked = [];
  let refusal = "Your organization has used today's web-task allowance.";
  const tools = webTools({ record: (call) => calls.push(call), gate: async (call) => (asked.push(call), refusal), pollMs: 1 });
  const task = tools.find((t) => t.name === "web_task");

  const seen = agent(
    [STARTED, ...progress(2), { type: "COMPLETE", run_id: "r1", status: "COMPLETED", result: { answer: "£23.21", final_url: "https://books.toscrape.com/x" } }],
    [finished("COMPLETED", 2)],
  );
  const refused = await task.run({ data: { goal: "Find the cheapest travel book", url: "books.toscrape.com", why: "needs a category click" } });
  expect(refused.output).toBe("Not run: Your organization has used today's web-task allowance. Tell your owner, and offer to do it on your computer instead.");
  expect(seen).toHaveLength(0);
  expect(asked[0]).toEqual({ callId: expect.any(String), siteKey: "mates.web_task", maxCostUsd: DEFAULT_MAX_STEPS * AGENT_USD_PER_STEP });

  refusal = null;
  const done = await task.run({ data: { goal: "Find the cheapest travel book", url: "books.toscrape.com", why: "needs a category click" } });
  expect(seen[0].body.url).toBe("https://books.toscrape.com");
  expect(done.output).toContain("Done. 2 steps");
  expect(done.output).toContain(`about ${creditsOf(0.032)} credits`);
  expect(done.output).toContain("Ended on: https://books.toscrape.com/x");
  expect(done.output).toContain("Answer:\n£23.21");
  const waiting = Date.now();
  while (!calls.length && Date.now() - waiting < 3_000) await new Promise((resolve) => setTimeout(resolve, 1));
  expect(calls).toEqual([{ provider: "tinyfish", siteKey: "mates.web_task", model: "agent", unit: "steps", callId: asked[1].callId, quantity: 2, costUsd: 0.032 }]);
  log.mockRestore();
});

test("Slack titles a web task in words", () => {
  expect(stepTitle("web_task")).toBe("Working on a site");
});


// ---- the gate and the ledger, against an in-memory database ------------------

// Reads hand back copies, as Convex does: the ledger computes a settled
// row's charge from the row as it was before the patch.
class MemoryDb {
  constructor(rows) {
    this.rows = rows;
    this.next = 1;
  }
  normalizeId(table, id) {
    return id.startsWith(`${table}:`) ? id : null;
  }
  find(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id);
  }
  async get(id) {
    const row = this.find(id);
    return row ? { ...row } : null;
  }
  async insert(table, value) {
    const row = { _id: `${table}:n${this.next++}`, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }
  async patch(id, value) {
    Object.assign(this.find(id), value);
  }
  query(table) {
    const tests = [];
    const q = { eq: (k, v) => (tests.push((r) => r[k] === v), q), gte: (k, v) => (tests.push((r) => r[k] >= v), q) };
    const result = () => (this.rows[table] ?? []).filter((row) => tests.every((t) => t(row))).map((row) => ({ ...row }));
    return {
      withIndex: (_name, build) => {
        build?.(q);
        return { first: async () => result()[0] ?? null, unique: async () => result()[0] ?? null, collect: async () => result() };
      },
    };
  }
}

const now = Date.now();
function world({ plan = "team", usedCredits = 0, todayRows = [] } = {}) {
  return new MemoryDb({
    mates: [{ _id: "mates:ada", organizationId: "organizations:acme", ownerId: "users:owner" }],
    organizations: [{ _id: "organizations:acme", plan, subscriptionStatus: "active" }],
    // The mate's owner holds a seat: a wallet's allotment is an active member's.
    memberships: [{ _id: "memberships:owner", orgId: "organizations:acme", userId: "users:owner", status: "active", role: "member" }],
    billingPeriods: [{ _id: "billingPeriods:p", organizationId: "organizations:acme", status: "active", plan, billingInterval: "monthly", periodStart: now - 1e9, periodEnd: now + 1e9 }],
    userCreditUsage: usedCredits
      ? [{ _id: "userCreditUsage:u", organizationId: "organizations:acme", userId: "users:owner", billingPeriodId: "billingPeriods:p", usedMicros: usedCredits * MICROS_PER_CREDIT, drawnMicros: 0 }]
      : [],
    creditGrants: [],
    organizationUsage: [],
    aiCostEvents: todayRows.map((row, i) => ({
      _id: `aiCostEvents:t${i}`, organizationId: "organizations:acme", siteKey: "mates.web_task", occurredAt: now - 1_000, ...row,
    })),
  });
}

async function withSecret(run) {
  const previous = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.FLUE_AGENT_SECRET;
    else process.env.FLUE_AGENT_SECRET = previous;
  }
}

const ask = { secret: "glue", instanceId: "mates:ada", siteKey: "mates.web_task", provider: "tinyfish", model: "agent", unit: "steps", maxCostUsd: 0.64 };

test("the gate allows a run the wallet and the day cover, and opens its ledger row", async () => {
  const { authorizeToolSpend } = await import("../apps/web/convex/ai/flueCosts.ts");
  const db = world();
  const answer = await withSecret(() => authorizeToolSpend._handler({ db, scheduler }, { ...ask, callId: "c1" }));
  expect(answer).toEqual({ ok: true });
  expect(db.rows.aiCostEvents).toEqual([
    expect.objectContaining({ idempotencyKey: "flue-tool:mates:ada:c1", status: "attempted", costStatus: "pending", siteKey: "mates.web_task", provider: "tinyfish", userId: "users:owner", unit: "steps" }),
  ]);
});

test("no amount already spent today closes the gate: the limits are the provider's own", async () => {
  const { authorizeToolSpend } = await import("../apps/web/convex/ai/flueCosts.ts");
  const db = world({ todayRows: [{ status: "completed", costMicros: 5_000_000_000 }] });
  for (const callId of ["c1", "c2"]) {
    expect(await withSecret(() => authorizeToolSpend._handler({ db, scheduler }, { ...ask, callId }))).toEqual({ ok: true });
  }
  expect(db.rows.aiCostEvents.filter((r) => r.status === "attempted")).toHaveLength(2);
});

test("a run settles the row the gate opened, estimated from the steps or as the provider stated it", async () => {
  const { authorizeToolSpend, recordToolCall } = await import("../apps/web/convex/ai/flueCosts.ts");
  const db = world();
  const record = { secret: "glue", instanceId: "mates:ada", siteKey: "mates.web_task", provider: "tinyfish", model: "agent", unit: "steps" };
  await withSecret(async () => {
    await authorizeToolSpend._handler({ db, scheduler }, { ...ask, callId: "c1" });
    await recordToolCall._handler({ db, scheduler }, { ...record, callId: "c1", quantity: 12, costUsd: 12 * 0.016 });
    await recordToolCall._handler({ db, scheduler }, { ...record, callId: "c2", quantity: 3, costUsd: 0.05, costIsProviderReported: true });
  });
  const [estimated, stated] = db.rows.aiCostEvents;
  expect(db.rows.aiCostEvents).toHaveLength(2);
  expect(estimated).toMatchObject({ idempotencyKey: "flue-tool:mates:ada:c1", status: "completed", quantity: 12, costMicros: 192_000, costStatus: "estimated" });
  expect(stated).toMatchObject({ status: "completed", quantity: 3, costMicros: 50_000, costStatus: "provider_reported" });
});
