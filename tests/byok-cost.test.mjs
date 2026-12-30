import { describe, expect, test } from "bun:test";
import { billedCost as webBilledCost } from "../apps/web/convex/lib/ai/billedCost.ts";
import { billedCost as flueBilledCost } from "../apps/agents/flue/src/billed-cost.ts";

let costLedgerModule;
try {
  costLedgerModule = await import("../apps/web/convex/lib/ai/costLedger.ts");
} catch {
  costLedgerModule = null;
}

// With our own Anthropic, OpenAI and Google keys in OpenRouter (BYOK), a
// call's `usage.cost` is only OpenRouter's fee - zero inside the monthly
// allowance - and what the provider bills us is in
// `cost_details.upstream_inference_cost`. Both usage objects below have
// the shape OpenRouter returns.

const byokHaiku = {
  prompt_tokens: 14,
  completion_tokens: 4,
  total_tokens: 18,
  cost: 0,
  is_byok: true,
  cost_details: {
    upstream_inference_cost: 3.4e-5,
    upstream_inference_prompt_cost: 1.4e-5,
    upstream_inference_completions_cost: 2e-5,
  },
};

const sharedGemini = {
  prompt_tokens: 7,
  completion_tokens: 12,
  total_tokens: 19,
  cost: 5.025e-5,
  is_byok: false,
  cost_details: { upstream_inference_cost: 5.025e-5 },
};

const helpers = { web: webBilledCost, flue: flueBilledCost };

for (const [name, billedCost] of Object.entries(helpers)) {
  describe(`billedCost (${name})`, () => {
    test("a call on our own provider key costs OpenRouter's fee plus the provider's bill", () => {
      expect(billedCost(byokHaiku)).toBeCloseTo(3.4e-5, 12);
      expect(billedCost({ ...byokHaiku, cost: 2e-6 })).toBeCloseTo(3.6e-5, 12);
    });

    test("a call on OpenRouter's capacity costs what it states, not twice", () => {
      expect(billedCost(sharedGemini)).toBe(5.025e-5);
      expect(billedCost({ cost: 0.01 })).toBe(0.01);
    });

    test("no stated cost stays unknown", () => {
      expect(billedCost(undefined)).toBeUndefined();
      expect(billedCost(null)).toBeUndefined();
      expect(billedCost({ prompt_tokens: 3 })).toBeUndefined();
      expect(billedCost({ cost: 0, is_byok: true })).toBe(0);
      expect(billedCost({ cost: 0, is_byok: true, cost_details: null })).toBe(0);
    });
  });
}

describe("the ledger on a BYOK call", () => {
  test("settles at the provider's bill, as stated by OpenRouter", () => {
    expect(costLedgerModule).not.toBeNull();
    expect(
      costLedgerModule.buildSettlement({ model: "anthropic/claude-haiku-4.5", usage: byokHaiku }),
    ).toMatchObject({ costMicros: 34, costStatus: "provider_reported", inputTokens: 14, outputTokens: 4 });
  });
});

describe("every reader of OpenRouter's cost goes through billedCost", () => {
  const read = (path) => Bun.file(new URL(`../${path}`, import.meta.url)).text();

  test("no file reads usage.cost on its own", async () => {
    const files = [
      "apps/web/convex/lib/ai/costLedger.ts",
      "apps/web/convex/lib/ai/decide.ts",
      "apps/agents/flue/src/openrouter-cost.ts",
      "apps/agents/flue/src/router.ts",
      "apps/agents/flue/src/image-tools.ts",
    ];
    for (const file of files) {
      const source = await read(file);
      expect({ file, uses: source.includes("billedCost(") }).toEqual({ file, uses: true });
      expect({ file, raw: /usage\??\.cost\b|\)\.cost\b/.test(source) }).toEqual({ file, raw: false });
    }
  });
});
