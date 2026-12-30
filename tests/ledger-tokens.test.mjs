import { describe, expect, test } from "bun:test";
import { usageTokens } from "../apps/web/convex/lib/ai/usageTokens.ts";
import { buildSettlement } from "../apps/web/convex/lib/ai/costLedger.ts";
import { modelCallOf } from "../apps/agents/flue/src/openrouter-cost.ts";
import { turnUsage } from "../apps/agents/flue/src/turn-usage.ts";

// Every LLM row carries the whole prompt and completion, and how much of
// each was cache or reasoning. Before
// this, Flue rows took pi-ai's `input`, which is the prompt less the cache,
// so a turn that mostly hit the cache recorded almost no input.

// The shape OpenRouter returns for a Claude turn that mostly hit the cache.
const claudeTurn = {
  prompt_tokens: 18_250,
  completion_tokens: 412,
  total_tokens: 18_662,
  cost: 0.0123,
  is_byok: false,
  prompt_tokens_details: { cached_tokens: 17_900, cache_write_tokens: 340 },
  completion_tokens_details: { reasoning_tokens: 120 },
};

describe("OpenRouter usage in the ledger's columns", () => {
  test("input and output are totals; cache and reasoning say how much of them", () => {
    expect(usageTokens(claudeTurn)).toEqual({
      inputTokens: 18_250,
      outputTokens: 412,
      cacheReadTokens: 17_900,
      cacheWriteTokens: 340,
      reasoningTokens: 120,
    });
  });

  test("a count the provider did not state is left out, and zero is kept", () => {
    expect(usageTokens({ prompt_tokens: 10, completion_tokens: 2 })).toEqual({ inputTokens: 10, outputTokens: 2 });
    expect(usageTokens({ prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 0 } }))
      .toEqual({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 0 });
    expect(usageTokens({ prompt_tokens: 10, prompt_tokens_details: null, completion_tokens_details: { reasoning_tokens: null } }))
      .toEqual({ inputTokens: 10 });
    expect(usageTokens(null)).toEqual({});
  });

  test("buildSettlement carries the breakdown and leaves the cost as stated", () => {
    expect(buildSettlement({ model: "anthropic/claude-sonnet-4.6", usage: claudeTurn })).toEqual({
      inputTokens: 18_250,
      outputTokens: 412,
      cacheReadTokens: 17_900,
      cacheWriteTokens: 340,
      reasoningTokens: 120,
      quantity: 18_662,
      costMicros: 12_300,
      costStatus: "provider_reported",
    });
  });
});

describe("a Flue turn's tokens", () => {
  test("the fetch wrapper keeps every count OpenRouter states", () => {
    expect(modelCallOf({ id: "gen-1", model: "anthropic/claude-sonnet-4.6", usage: claudeTurn }, "s", 5)).toEqual({
      id: "gen-1",
      model: "anthropic/claude-sonnet-4.6",
      cost: 0.0123,
      promptTokens: 18_250,
      completionTokens: 412,
      cachedTokens: 17_900,
      cacheWriteTokens: 340,
      reasoningTokens: 120,
      session: "s",
      at: 5,
    });
    expect(modelCallOf({ id: "gen-2", usage: { prompt_tokens: 3 } }, null, 1)).toBeUndefined();
  });

  test("OpenRouter's figures win when the turn's generation was caught", () => {
    const billed = modelCallOf({ id: "gen-1", model: "m", usage: claudeTurn }, null, 0);
    // pi-ai's own usage for the same turn: its `input` is what was neither read nor written.
    const pi = { input: 10, output: 412, cacheRead: 17_900, cacheWrite: 340, totalTokens: 18_662, cost: { total: 0 } };
    expect(turnUsage(pi, billed)).toEqual({
      input: 18_250,
      output: 412,
      totalTokens: 18_662,
      cacheRead: 17_900,
      cacheWrite: 340,
      reasoning: 120,
      costUsd: 0.0123,
      costIsProviderReported: true,
    });
  });

  test("without OpenRouter's figures, pi-ai's cache counts go back into the prompt", () => {
    const pi = { input: 10, output: 412, cacheRead: 17_900, cacheWrite: 340, totalTokens: 18_662, reasoning: 0, cost: { total: 0.01 } };
    expect(turnUsage(pi, undefined)).toEqual({
      input: 18_250,
      output: 412,
      totalTokens: 18_662,
      cacheRead: 17_900,
      cacheWrite: 340,
      reasoning: 0,
      costUsd: 0.01,
      costIsProviderReported: false,
    });
    expect(turnUsage(undefined, undefined)).toBeUndefined();
  });

  test("the ledger writes the breakdown on the turn's row", async () => {
    const { record } = await import("../apps/web/convex/ai/flueCosts.ts");
    const previous = process.env.FLUE_AGENT_SECRET;
    process.env.FLUE_AGENT_SECRET = "glue";
    const rows = [];
    const builder = "microAppSessions:b1";
    const db = {
      normalizeId: (table, id) => (table === "microAppSessions" && id === builder ? id : null),
      // An app's builder: booked to its organization and the person who created the app.
      get: async (id) =>
        id === builder ? { _id: id, organizationId: "organizations:o1", createdBy: "users:u1", appId: "microApps:a1" } : null,
      query: () => ({ withIndex: (_name, build) => {
        let key;
        const q = { eq: (_field, value) => ((key = value), q) };
        build(q);
        return { first: async () => rows.find((r) => r.idempotencyKey === key) ?? null };
      } }),
      insert: async (_table, row) => (rows.push({ _id: `aiCostEvents:${rows.length}`, ...row }), `aiCostEvents:${rows.length - 1}`),
      patch: async (id, fields) => Object.assign(rows.find((r) => r._id === id), fields),
    };
    const billed = modelCallOf({ id: "gen-1", model: "anthropic/claude-sonnet-4.6", usage: claudeTurn }, null, 0);
    try {
      await record._handler({ db }, {
        secret: "glue", instanceId: builder, turnId: "t1", agent: "lead", provider: "openrouter",
        model: "anthropic/claude-sonnet-4.6", providerRequestId: "gen-1", usage: turnUsage(undefined, billed),
      });
    } finally {
      if (previous === undefined) delete process.env.FLUE_AGENT_SECRET;
      else process.env.FLUE_AGENT_SECRET = previous;
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      siteKey: "apps.builder", recordedBy: "flue", ownerType: "organization", status: "completed",
      inputTokens: 18_250, outputTokens: 412, cacheReadTokens: 17_900, cacheWriteTokens: 340, reasoningTokens: 120,
      quantity: 18_662, costMicros: 12_300, costStatus: "provider_reported",
    });
  });
});
