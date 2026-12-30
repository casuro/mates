import { describe, expect, test } from "bun:test";

let costLedgerModule;
try {
  costLedgerModule = await import("../apps/web/convex/lib/ai/costLedger.ts");
} catch {
  costLedgerModule = null;
}

const aiClientSource = await Bun.file(
  new URL("../apps/web/convex/lib/ai/client.ts", import.meta.url),
).text();
const flueObserverSource = await Bun.file(
  new URL("../apps/agents/flue/src/observer.ts", import.meta.url),
).text();
const flueCostsSource = await Bun.file(
  new URL("../apps/web/convex/ai/flueCosts.ts", import.meta.url),
).text();
const meterSource = await Bun.file(
  new URL("../apps/web/convex/lib/ai/meter.ts", import.meta.url),
).text();
const meteredSources = await Promise.all(
  [
    "mates/quickStart.ts",
  ].map((file) => Bun.file(new URL(`../apps/web/convex/${file}`, import.meta.url)).text()),
);

describe("AI cost ledger", () => {
  test("uses provider cost when present and the catalog estimate when it is absent", () => {
    expect(costLedgerModule).not.toBeNull();

    expect(costLedgerModule.buildSettlement({
      model: "openai/gpt-4o-mini",
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 },
    })).toMatchObject({
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      quantity: 2_000_000,
      // Integer micro-USD: $0.75 of input and output at gpt-4o-mini rates.
      costMicros: 750_000,
      costStatus: "estimated",
    });
    expect(costLedgerModule.buildSettlement({
      model: "unknown/model",
      usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    }).costStatus).toBe("unavailable");
    expect(costLedgerModule.buildSettlement({
      model: "openai/gpt-4o-mini",
      usage: { cost: 0, prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    })).toMatchObject({ costMicros: 0, costStatus: "provider_reported" });
  });

  test("uses a stable call id as the cost-event idempotency key", () => {
    expect(costLedgerModule).not.toBeNull();
    expect(costLedgerModule.costEventKey("call-123")).toBe("call-123");
  });

  test("keeps a failed provider call as an unknown-cost event", () => {
    expect(costLedgerModule).not.toBeNull();
    expect(costLedgerModule.buildFailure({ error: "network reset" })).toEqual({
      error: "network reset",
      costStatus: "unknown",
    });
  });

  test("does not overwrite an already-settled event", () => {
    expect(costLedgerModule).not.toBeNull();
    expect(costLedgerModule.shouldSettle("completed", "completed")).toBe(false);
    expect(costLedgerModule.shouldSettle("attempted", "failed")).toBe(true);
    expect(costLedgerModule.shouldSettle("failed", "completed", "Ledger settlement timed out")).toBe(true);
  });

  test("starts cost accounting before each shared OpenRouter request and settles it afterwards", () => {
    expect(aiClientSource.indexOf("costLedger.start")).toBeGreaterThan(-1);
    expect(aiClientSource.indexOf("costLedger.start")).toBeLessThan(
      aiClientSource.indexOf("fetch(OPENROUTER_URL"),
    );
    expect(aiClientSource).toContain("costLedger.settle");
  });

  test("records each Flue model turn through the secret-authenticated ledger boundary", () => {
    expect(flueObserverSource).toContain("ai.flueCosts.start");
    expect(flueObserverSource).toContain("ai.flueCosts.record");
    expect(flueCostsSource).toContain("requireServerSecret");
    expect(flueCostsSource).toContain('"estimated"');
    expect(flueObserverSource).toContain("e.isError");
  });

  test("resolves a Flue owner from the instance, so mates and app builders are billed", () => {
    for (const table of ["microAppSessions", "mates"]) {
      expect(flueCostsSource).toMatch(
        new RegExp(`normalizeId\\(\\s*"${table}"`),
      );
    }
    expect(flueCostsSource).toContain('siteKey: "mates.turn"');
    expect(flueCostsSource).toContain("recordRouting");
  });

  test("meters the calls that bill by time or volume rather than by token", () => {
    expect(meterSource).toContain('costStatus:');
    expect(meterSource).toContain('"unavailable"');
    // Volume without a price is a recorded row, never a dropped one.
    expect(meterSource).toContain("quantity: result.quantity");
    for (const source of meteredSources) {
      expect(source).toContain("meter(");
    }
  });
});

describe("AI cost ledger units", () => {
  test("converts dollars to integer micro-USD without float drift", () => {
    expect(costLedgerModule).not.toBeNull();
    // The three shapes that matter: a sub-cent cost, a round one, and the
    // repeating binary fraction that makes float ledgers drift.
    expect(costLedgerModule.toMicros(0.004587396)).toBe(4587);
    expect(costLedgerModule.toMicros(12)).toBe(12_000_000);
    expect(costLedgerModule.toMicros(0.1) + costLedgerModule.toMicros(0.2)).toBe(300_000);
  });

  test("counts a quantity even when the provider omits a total", () => {
    expect(
      costLedgerModule.buildSettlement({
        model: "openai/gpt-4o-mini",
        usage: { prompt_tokens: 30, completion_tokens: 12 },
      }).quantity,
    ).toBe(42);
  });
});
