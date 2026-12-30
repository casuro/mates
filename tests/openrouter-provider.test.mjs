import { expect, test } from "bun:test";
import { clampThinkingLevel } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/index.js";
import { streamSimple } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js";
import { registeredModels } from "../apps/agents/flue/src/providers.ts";

// The openrouter provider registers one API, chat completions, with the tool
// cap around it (apps/agents/flue/src/providers.ts). pi-ai 1.x lists OpenRouter's
// Claude models on its Anthropic-compatible endpoint instead, and a mate
// turn routed to Claude Haiku 5.5 failed with "404: Not Found" until they
// were moved back onto completions.

const models = registeredModels();
const byId = (id) => models.find((m) => m.id === id);

test("every registered model is sent over OpenRouter's chat completions", () => {
  const elsewhere = models.filter((m) => m.api !== "openai-completions" || m.baseUrl !== "https://openrouter.ai/api/v1");
  expect(elsewhere.map((m) => `${m.id} ${m.api} ${m.baseUrl}`)).toEqual([]);
});

test("a Claude model keeps pi-ai's description, and thinking can still be turned off", () => {
  const haiku = byId("anthropic/claude-haiku-5.5");
  expect(haiku).toBeDefined();
  expect(haiku.reasoning).toBe(true);
  expect(haiku.compat).toEqual({ supportsDeveloperRole: false, thinkingFormat: "openrouter" });
  expect(clampThinkingLevel(haiku, "off")).toBe("off");
  expect(clampThinkingLevel(haiku, "high")).toBe("high");
  expect(haiku.maxTokens).toBeLessThanOrEqual(32768);
});

test("a model Mates declares itself is registered once, as declared", () => {
  const glm = models.filter((m) => m.id === "z-ai/glm-5.3-flash");
  expect(glm).toHaveLength(1);
  // Reasoning is mandatory for it on OpenRouter, so no flag is ever sent.
  expect(glm[0].reasoning).toBe(false);
  expect(byId("z-ai/glm-5.3-flash:cheapest")).toBeDefined();
  expect(new Set(models.map((m) => m.id)).size).toBe(models.length);
});

// What a request says about thinking, stopped before it leaves the machine.
async function thinkingSent(id, reasoning) {
  let sent;
  const stream = streamSimple(
    byId(id),
    { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
    {
      apiKey: "test",
      reasoning,
      onPayload: (payload) => {
        sent = payload;
        throw new Error("not sent");
      },
    },
  );
  for await (const _ of stream) {
  }
  expect(sent).toBeDefined();
  return sent.reasoning;
}

// A routed mate turn asks for thinking off. Sonnet 5.5 cannot stop thinking,
// and "none" failed every turn routed to it: "Reasoning is mandatory for
// this endpoint and cannot be disabled".
test.each([
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-sonnet-5.5:cheapest",
  "anthropic/claude-opus-5.5",
  "anthropic/claude-fable-5.1",
  "openai/gpt-5.1-codex-mini",
])("thinking off on %s, which always thinks, is sent as its lowest effort", async (id) => {
  // The agent loop may pass "off" on or leave the level out.
  expect(await thinkingSent(id, "off")).toEqual({ effort: "low" });
  expect(await thinkingSent(id, undefined)).toEqual({ effort: "low" });
  expect(await thinkingSent(id, "high")).toEqual({ effort: "high" });
});

test.each(["anthropic/claude-haiku-5.5", "anthropic/claude-opus-5"])("thinking off on %s is really off", async (id) => {
  expect(await thinkingSent(id, "off")).toEqual({ effort: "none" });
  expect(await thinkingSent(id, undefined)).toEqual({ effort: "none" });
});

test("no model that always thinks is ever told not to", async () => {
  const always = models.filter((m) => m.reasoning && m.thinkingLevelMap?.off === null);
  for (const m of always) expect((await thinkingSent(m.id, undefined))?.effort).not.toBe("none");
});
