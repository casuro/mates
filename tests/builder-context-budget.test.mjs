import { expect, test } from "bun:test";
import { compactionWithin, contextWindowOf } from "../apps/agents/flue/src/providers.ts";

// A builder conversation was left to grow until Flue's default compaction,
// which waits for the model's whole window (1.3M tokens for GLM 5.3 Flash).
// At 394k tokens every turn failed with "Upstream idle timeout exceeded".
// The builder now compacts at a fixed budget (apps/agents/flue/src/providers.ts).

test("GLM 5.3 Flash compacts at the budget, not at its 1.3M window", () => {
  expect(contextWindowOf("openrouter/z-ai/glm-5.3-flash")).toBe(1310720);
  expect(contextWindowOf("openrouter/z-ai/glm-5.3-flash:cheapest")).toBe(1310720);
  const compaction = compactionWithin("openrouter/z-ai/glm-5.3-flash", 160_000, 40_000);
  // Flue compacts when used tokens pass contextWindow - reserveTokens.
  expect(1310720 - compaction.reserveTokens).toBe(160_000);
  expect(compaction.keepRecentTokens).toBe(40_000);
});

test("a model whose window is already within the budget keeps Flue's default", () => {
  expect(compactionWithin("openrouter/openai/gpt-4o-mini", 300_000, 40_000)).toBeUndefined();
  expect(compactionWithin("openrouter/no/such-model", 160_000, 40_000)).toBeUndefined();
});
