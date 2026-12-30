import { describe, expect, test } from "bun:test";
import { cacheBreakpoint, forModel, marksCache, textOf } from "../apps/web/convex/lib/ai/client.ts";

// Anthropic models through OpenRouter cache only where a request marks
// cache_control; every other vendor caches a repeated prefix by itself.
// A long prompt shared by many
// calls is split where its shared head ends, marked there for Anthropic,
// and sent to everyone else exactly as before.

const messages = [
  { role: "system", content: "rules" },
  { role: "user", content: [cacheBreakpoint("shared head\n\n"), { type: "text", text: "this call's tail" }] },
];

describe("cache marks", () => {
  test("an Anthropic model gets the mark", () => {
    expect(marksCache("anthropic/claude-opus-5.5")).toBe(true);
    expect(forModel("anthropic/claude-opus-5.5", messages)[1].content).toEqual([
      { type: "text", text: "shared head\n\n", cache_control: { type: "ephemeral" } },
      { type: "text", text: "this call's tail" },
    ]);
  });

  test("any other model gets the plain string the blocks were split from", () => {
    for (const model of ["openai/gpt-6.2-sol", "google/gemini-4-neon", "x-ai/grok-4.6", "moonshotai/kimi-k3"]) {
      expect(marksCache(model)).toBe(false);
      expect(forModel(model, messages)).toEqual([
        { role: "system", content: "rules" },
        { role: "user", content: "shared head\n\nthis call's tail" },
      ]);
    }
  });

  test("a message with an image keeps its blocks, without the mark", () => {
    const image = { type: "image_url", image_url: { url: "https://x/y.png" } };
    const [msg] = forModel("openai/gpt-4o", [{ role: "user", content: [cacheBreakpoint("look"), image] }]);
    expect(msg.content).toEqual([{ type: "text", text: "look" }, image]);
  });

  test("the router reads a split message as its text", () => {
    expect(textOf(messages[1].content)).toBe("shared head\n\nthis call's tail");
  });
});
