import { afterEach, expect, spyOn, test } from "bun:test";
import { MAX_FETCH_URLS, TinyFishError, errorKind, fetchPages, search, tinyfishEnabled } from "../apps/agents/flue/src/tinyfish.ts";
import { PAGE_CHARS, formatPages, formatSearch, webTools } from "../apps/agents/flue/src/web-tools.ts";
import { stepTitle } from "../apps/agents/flue/src/channels/slack.ts";

// A mate reads the web through TinyFish's Search and Fetch, with its
// computer off. The key on the Flue host
// is the switch: without it the tools are not offered at all.

const KEY = "tf-test-key";
const realFetch = globalThis.fetch;
const env = process.env.TINYFISH_API_KEY;

afterEach(() => {
  globalThis.fetch = realFetch;
  if (env === undefined) delete process.env.TINYFISH_API_KEY;
  else process.env.TINYFISH_API_KEY = env;
});

/** Answers every request with `status` and `body`, keeping what was asked. */
function answer(status, body) {
  const seen = [];
  globalThis.fetch = async (input, init) => {
    seen.push({ url: String(input), init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return seen;
}

const quiet = () => spyOn(console, "log").mockImplementation(() => {});

test("search sends the query and its options as TinyFish names them, with the key", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const seen = answer(200, {
    results: [
      { position: 1, title: "Skift", url: "https://skift.com/", snippet: "Travel news", site_name: "skift.com" },
      { position: 2, title: "No URL" },
    ],
  });
  const results = await search("travel news", {
    includeDomains: ["skift.com", "reuters.com"],
    excludeDomains: ["pinterest.com"],
    location: "US",
    language: "en",
    page: 1,
  });
  const url = new URL(seen[0].url);
  expect(url.origin).toBe("https://api.search.tinyfish.ai");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    query: "travel news",
    include_domains: "skift.com,reuters.com",
    exclude_domains: "pinterest.com",
    location: "US",
    language: "en",
    page: "1",
  });
  expect(new Headers(seen[0].init.headers).get("X-API-Key")).toBe(KEY);
  expect(results).toEqual([{ position: 1, title: "Skift", url: "https://skift.com/", snippet: "Travel news", siteName: "skift.com" }]);
  expect(log.mock.calls[0][0]).toMatch(/^\[tinyfish\] search \d+ms 2 results$/);
  log.mockRestore();
});

test("fetch posts the URLs for Markdown and keeps each page's failure to itself", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  const seen = answer(200, {
    results: [{ url: "https://example.com", final_url: "https://example.com/", title: "Example Domain", text: "Hello" }],
    errors: [{ url: "https://blocked.example", error: "bot_blocked" }],
  });
  const outcome = await fetchPages(["https://example.com", "https://blocked.example"]);
  expect(seen[0].url).toBe("https://api.fetch.tinyfish.ai");
  expect(seen[0].init.method).toBe("POST");
  expect(JSON.parse(seen[0].init.body)).toEqual({ urls: ["https://example.com", "https://blocked.example"], format: "markdown", per_url_timeout_ms: 15000 });
  expect(outcome).toEqual({
    pages: [{ url: "https://example.com", finalUrl: "https://example.com/", title: "Example Domain", text: "Hello" }],
    failures: [{ url: "https://blocked.example", error: "bot_blocked" }],
  });
  expect(log.mock.calls[0][0]).toMatch(/^\[tinyfish\] fetch \d+ms 1 pages, 5 chars, 1 failed$/);
  log.mockRestore();
});

test("fetch takes at most ten URLs, and asks nothing of TinyFish past that", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const seen = answer(200, { results: [] });
  const log = quiet();
  const urls = Array.from({ length: MAX_FETCH_URLS + 1 }, (_, i) => `https://example.com/${i}`);
  await expect(fetchPages(urls)).rejects.toMatchObject({ kind: "bad_request" });
  expect(seen).toHaveLength(0);
  log.mockRestore();
});

test("a failed answer becomes one error kind with a plain message", async () => {
  process.env.TINYFISH_API_KEY = KEY;
  const log = quiet();
  for (const [status, kind] of [[401, "auth"], [429, "rate_limit"], [402, "balance"], [500, "unavailable"], [503, "unavailable"], [400, "bad_request"]]) {
    answer(status, { error: { code: "X", message: "Upstream says no" } });
    const error = await search("anything").catch((e) => e);
    expect(error).toBeInstanceOf(TinyFishError);
    expect(error.kind).toBe(kind);
    expect(error.message).toContain(`HTTP ${status}: Upstream says no`);
    expect(errorKind(status)).toBe(kind);
  }
  expect(log.mock.calls.at(-1)[0]).toMatch(/error bad_request$/);
  log.mockRestore();
});

test("results are capped in length, and a long page is clipped with a note", () => {
  const listed = formatSearch("q", [{ position: 1, title: "T".repeat(400), url: "https://a.example/", snippet: "s ".repeat(1000) }]);
  expect(listed.length).toBeLessThan(500);
  expect(listed).toContain("https://a.example/");

  const long = formatPages({
    pages: [{ url: "https://a.example", finalUrl: "https://a.example/", title: "A", text: "x".repeat(PAGE_CHARS + 500) }],
    failures: [{ url: "https://b.example", error: "login_required" }],
  });
  expect(long).toContain("## A\nURL: https://a.example/");
  expect(long).toContain(`[Clipped: showing 12,000 of ${(PAGE_CHARS + 500).toLocaleString("en-US")} characters.]`);
  expect(long).toContain("## Could not read https://b.example\nlogin required");
  expect(long.length).toBeLessThan(PAGE_CHARS + 300);
});

test("the tools are offered only with a key, and each call is recorded, failed ones too", async () => {
  delete process.env.TINYFISH_API_KEY;
  expect(tinyfishEnabled()).toBe(false);
  expect(webTools({ record: () => {}, gate: async () => null })).toEqual([]);

  process.env.TINYFISH_API_KEY = KEY;
  const calls = [];
  const tools = webTools({ record: (call) => calls.push(call), gate: async () => null });
  expect(tools.map((t) => t.name)).toEqual(["web_search", "web_fetch", "web_task"]);

  const log = quiet();
  answer(200, { results: [{ position: 1, title: "Hit", url: "https://hit.example/", snippet: "yes" }] });
  const found = await tools[0].run({ data: { query: "travel news" } });
  expect(found.output).toContain("1. Hit\n   https://hit.example/\n   yes");

  answer(429, { error: { code: "RATE_LIMIT_EXCEEDED", message: "Slow down" } });
  await expect(tools[1].run({ data: { urls: ["https://a.example", "https://a.example"] } })).rejects.toThrow(/rate limiting.*offer to look on your computer/);
  expect(calls).toEqual([
    { provider: "tinyfish", siteKey: "mates.web_search", model: "search", unit: "requests", quantity: 1, costUsd: 0 },
    { provider: "tinyfish", siteKey: "mates.web_fetch", model: "fetch", unit: "urls", quantity: 1, costUsd: 0, error: expect.stringMatching(/^rate_limit: /) },
  ]);
  log.mockRestore();
});

test("Slack titles the steps in words", () => {
  expect(stepTitle("web_search")).toBe("Searching the web");
  expect(stepTitle("web_fetch")).toBe("Reading a page");
});

test("each call lands on the ledger as a TinyFish row under the mate, at zero cost", async () => {
  const { recordToolCall } = await import("../apps/web/convex/ai/flueCosts.ts");
  const previous = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
  const rows = [];
  const db = {
    normalizeId: (table, id) => (table === "mates" && id === "mates:jack" ? id : null),
    get: async (id) => (id === "mates:jack" ? { _id: id, organizationId: "organizations:team", ownerId: "users:owner" } : null),
    query: () => ({ withIndex: (_name, build) => {
      let key;
      build({ eq: (_field, value) => (key = value) });
      return { first: async () => rows.find((r) => r.idempotencyKey === key) ?? null };
    } }),
    insert: async (_table, row) => (rows.push({ _id: `aiCostEvents:${rows.length}`, ...row }), `aiCostEvents:${rows.length - 1}`),
    patch: async (id, fields) => Object.assign(rows.find((r) => r._id === id), fields),
  };
  const base = { secret: "glue", instanceId: "mates:jack", provider: "tinyfish", unit: "urls", quantity: 2 };
  try {
    await recordToolCall._handler({ db }, { ...base, callId: "c1", siteKey: "mates.web_fetch", model: "fetch", costUsd: 0 });
    await recordToolCall._handler({ db }, { ...base, callId: "c2", siteKey: "mates.web_fetch", model: "fetch", error: "rate_limit: slow down" });
    await expect(recordToolCall._handler({ db }, { ...base, callId: "c3", siteKey: "evaluation.lead", model: "fetch" })).rejects.toThrow(/Unknown flue tool cost site/);
  } finally {
    if (previous === undefined) delete process.env.FLUE_AGENT_SECRET;
    else process.env.FLUE_AGENT_SECRET = previous;
  }
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    provider: "tinyfish", siteKey: "mates.web_fetch", costCategory: "Mates", recordedBy: "flue",
    organizationId: "organizations:team", userId: "users:owner", subjectType: "mate", subjectId: "mates:jack",
    unit: "urls", quantity: 2, costMicros: 0, costStatus: "estimated", status: "completed",
  });
  expect(rows[1]).toMatchObject({ status: "failed", costStatus: "unknown", error: "rate_limit: slow down" });
  expect(rows[1].costMicros).toBeUndefined();
});
