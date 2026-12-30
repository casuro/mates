import { afterEach, expect, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/server";
import { list, prune, sync, upsert } from "../apps/web/convex/ai/models.ts";

// The registry sync runs daily and rewrites every model from OpenRouter,
// with scores from Artificial Analysis. When that second source is out -
// no key, an error, a bad day - the sync must keep the scores it had (or
// take the weekly benchmark's) instead of writing them away, or "Smartest
// first" on Settings > Models silently becomes alphabetical.

class MemoryDb {
  constructor(rows = {}) {
    this.rows = rows;
    this.next = 0;
  }
  async insert(table, value) {
    const row = { _id: `${table}:${++this.next}`, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }
  async replace(id, value) {
    for (const rows of Object.values(this.rows)) {
      const at = rows.findIndex((row) => row._id === id);
      if (at !== -1) rows[at] = { _id: id, ...value };
    }
  }
  async delete(id) {
    for (const [table, rows] of Object.entries(this.rows)) {
      this.rows[table] = rows.filter((row) => row._id !== id);
    }
  }
  query(table) {
    const tests = [];
    const result = () => (this.rows[table] ?? []).filter((row) => tests.every((t) => t(row)));
    const field = (name) => ({ name });
    const chain = {
      first: async () => result()[0] ?? null,
      collect: async () => result(),
      take: async (n) => result().slice(0, n),
      withIndex: (_name, build) => {
        const q = { eq: (f, value) => (tests.push((row) => row[f] === value), q) };
        build?.(q);
        return chain;
      },
      filter: (build) => {
        const predicate = build({ field, lt: (f, value) => (row) => row[f.name] < value });
        tests.push(predicate);
        return chain;
      },
    };
    return chain;
  }
}

const OPENROUTER = [
  { id: "openai/gpt-5", name: "GPT-5", pricing: { prompt: "0.000001", completion: "0.000008" } },
  { id: "acme/alpha", name: "Alpha", pricing: { prompt: "0.0000001", completion: "0.0000004" } },
  { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", pricing: { prompt: "0.00000125", completion: "0.00001" } },
];
// The language models list as Artificial Analysis serves it since the
// legacy endpoint was retired: paged, creator by name, speed under
// performance_v3.
const AA = [
  {
    slug: "gpt-5",
    model_creator: { id: "c1", name: "OpenAI" },
    evaluations: { artificial_analysis_intelligence_index: 45, artificial_analysis_coding_index: null },
    pricing: { price_1m_input_tokens: 1.25, price_1m_output_tokens: 10 },
    performance_v3: { mean_output_tokens_per_second: 80, mean_time_to_first_token_seconds: 0.9 },
  },
  {
    slug: "alpha",
    model_creator: { id: "c2", name: "Acme" },
    evaluations: { artificial_analysis_intelligence_index: 12 },
    pricing: { price_1m_input_tokens: 0.1, price_1m_output_tokens: 0.4 },
  },
];
const realFetch = globalThis.fetch;
const realKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
  else process.env.ARTIFICIAL_ANALYSIS_API_KEY = realKey;
});

let aaCalls = [];

/** One model per page, so a sync that reads only page 1 misses one. */
function serve({ aaStatus = 200, proStatus = 200 } = {}) {
  aaCalls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "openrouter.ai") return Response.json({ data: OPENROUTER });
    aaCalls.push(url.pathname);
    if (aaStatus !== 200) return new Response("gone", { status: aaStatus });
    if (url.pathname.endsWith("/models") && proStatus !== 200) {
      return new Response("Pro+ only", { status: proStatus });
    }
    const page = Number(url.searchParams.get("page") ?? 1);
    return Response.json({
      tier: "free",
      pagination: { page, page_size: 1, total_pages: AA.length, has_more: page < AA.length },
      data: AA.slice(page - 1, page),
    });
  };
}

function actionCtx(db) {
  const handlers = { "ai/models:upsert": upsert, "ai/models:prune": prune };
  return {
    runMutation: (ref, args) => handlers[getFunctionName(ref)]._handler({ db }, args),
  };
}

const order = async (db) => (await list._handler({ db, auth: { getUserIdentity: async () => ({ subject: "owner" }) } }, { all: true })).map((m) => m.name);
const score = (db, modelId) => db.rows.aiModels.find((m) => m.modelId === modelId)?.intelligence;

test("a measured sync orders the registry smartest first", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serve();
  const result = await sync._handler(actionCtx(db), {});
  expect(result.measured).toBe(2);
  expect(result.unmeasured).toBeUndefined();
  expect(await order(db)).toEqual(["GPT-5", "Alpha", "Gemini 2.5 Pro"]);
});

test("a sync without the key keeps the scores it had", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serve();
  await sync._handler(actionCtx(db), {});

  delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
  const result = await sync._handler(actionCtx(db), {});
  expect(result.unmeasured).toBe("ARTIFICIAL_ANALYSIS_API_KEY is not set");
  expect(score(db, "openai/gpt-5")).toBe(45);
  expect(score(db, "acme/alpha")).toBe(12);
  expect(await order(db)).toEqual(["GPT-5", "Alpha", "Gemini 2.5 Pro"]);
});

test("a sync on a bad upstream day (or a retired endpoint) keeps the scores and says why", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serve();
  await sync._handler(actionCtx(db), {});

  serve({ aaStatus: 410 });
  const result = await sync._handler(actionCtx(db), {});
  expect(result.unmeasured).toBe("Artificial Analysis returned 410");
  expect(score(db, "openai/gpt-5")).toBe(45);
  expect(await order(db)).toEqual(["GPT-5", "Alpha", "Gemini 2.5 Pro"]);
});

test("an unscored model takes the weekly benchmark's score when the sync cannot measure", async () => {
  const db = new MemoryDb({
    modelBenchmarks: [
      { _id: "modelBenchmarks:1", modelId: "google/gemini-2.5-pro", aaSlug: "gemini-2-5-pro", intelligence: 50, codingIndex: 33.3 },
    ],
  });
  delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
  serve();
  await sync._handler(actionCtx(db), {});
  const gemini = db.rows.aiModels.find((m) => m.modelId === "google/gemini-2.5-pro");
  expect(gemini.intelligence).toBe(50);
  expect(gemini.codingIndex).toBe(33.3);
  expect(gemini.aaSlug).toBe("gemini-2-5-pro");
  expect((await order(db))[0]).toBe("Gemini 2.5 Pro");
});

test("a measured sync still drops a score Artificial Analysis no longer gives", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serve();
  await sync._handler(actionCtx(db), {});

  const alpha = AA.pop();
  try {
    await sync._handler(actionCtx(db), {});
  } finally {
    AA.push(alpha);
  }
  expect(score(db, "acme/alpha")).toBeUndefined();
});

test("reads every page, and the free list when the key is not Pro", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serve({ proStatus: 403 });
  const result = await sync._handler(actionCtx(db), {});
  expect(result.measured).toBe(2);
  expect(aaCalls).toEqual([
    "/api/v2/language/models",
    "/api/v2/language/models/free",
    "/api/v2/language/models/free",
  ]);
  const gpt = db.rows.aiModels.find((m) => m.modelId === "openai/gpt-5");
  expect(gpt.outputTokensPerSecond).toBe(80);
  expect(gpt.timeToFirstTokenSeconds).toBe(0.9);
  expect(gpt.codingIndex).toBeUndefined();
});

// Names the two services give one model differ in ways a plain comparison
// misses, and a model's own row may carry no score while a variant does.
function serveLists(openrouter, aa) {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "openrouter.ai") return Response.json({ data: openrouter });
    return Response.json({ pagination: { has_more: false }, data: aa });
  };
}
const or = (id) => ({ id, name: id, pricing: { prompt: "0.000001", completion: "0.000003" } });
const aa = (slug, creator, intelligence) => ({
  slug,
  model_creator: { name: creator },
  evaluations: { artificial_analysis_intelligence_index: intelligence },
});

test("a slug that leads with its maker, and a first version's number, still match", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serveLists(
    [or("amazon/ergo-1.0"), or("tencent/hy4"), or("amazon/nova-pro-v1"), or("acme/beta-1.0"), or("acme/beta")],
    [aa("amazon-ergo", "Amazon", 38), aa("tencent-hy4", "Tencent", 35), aa("beta", "Acme", 20)],
  );
  await sync._handler(actionCtx(db), {});
  expect(score(db, "amazon/ergo-1.0")).toBe(38);
  expect(score(db, "tencent/hy4")).toBe(35);
  expect(score(db, "amazon/nova-pro-v1")).toBeUndefined();
  // "beta" is its own model: the first version does not take its score.
  expect(score(db, "acme/beta")).toBe(20);
  expect(score(db, "acme/beta-1.0")).toBeUndefined();
});

test("a model whose own row has no score takes its highest effort's, never a low one", async () => {
  const db = new MemoryDb();
  process.env.ARTIFICIAL_ANALYSIS_API_KEY = "test";
  serveLists(
    [or("acme/gamma"), or("acme/delta"), or("acme/omega-max"), or("acme/sigma")],
    [
      aa("gamma", "Acme", null), aa("gamma-low", "Acme", 11), aa("gamma-xhigh", "Acme", 31),
      aa("delta", "Acme", null), aa("delta-low", "Acme", 17),
      // A name that ends like an effort is the model itself.
      aa("omega-max", "Acme", 43),
      // The model's own score wins over any variant's.
      aa("sigma-xhigh", "Acme", 50), aa("sigma", "Acme", 44),
    ],
  );
  await sync._handler(actionCtx(db), {});
  expect(score(db, "acme/gamma")).toBe(31);
  expect(score(db, "acme/delta")).toBeUndefined();
  expect(score(db, "acme/omega-max")).toBe(43);
  expect(score(db, "acme/sigma")).toBe(44);
});
