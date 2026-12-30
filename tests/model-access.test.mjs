import { expect, test } from "bun:test";
import { MODEL_CATALOG } from "../apps/web/convex/lib/ai/catalog.ts";
import { allowedModels, defaultModels, toModelSpec } from "../apps/web/convex/lib/ai/dynamicModels.ts";

const catalogIds = MODEL_CATALOG.filter((m) => !m.router && !m.deprecated).map((m) => m.id);

test("allows the catalog by default, without the router or deprecated models", () => {
  const ids = allowedModels(new Set(), []).map((m) => m.id);
  expect(ids).toEqual(catalogIds);
  expect(ids).not.toContain("casuro/auto");
  expect(ids).not.toContain("openai/gpt-3.5-turbo");
});

test("a model an admin turned off leaves the list", () => {
  const ids = allowedModels(new Set(["anthropic/claude-opus-5"]), []).map((m) => m.id);
  expect(ids).not.toContain("anthropic/claude-opus-5");
  expect(ids.length).toBe(catalogIds.length - 1);
});

test("a model enabled from the registry joins it, after the catalog", () => {
  const fable = {
    id: "anthropic/claude-fable-5.1",
    label: "Claude Fable 5.1",
    provider: "anthropic",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    costPer1MInput: 10,
    costPer1MOutput: 50,
  };
  const ids = allowedModels(new Set(), [fable]).map((m) => m.id);
  expect(ids.at(-1)).toBe("anthropic/claude-fable-5.1");
  expect(ids.length).toBe(catalogIds.length + 1);
});

test("a registry row becomes the description flue registers a model from", () => {
  const spec = toModelSpec({
    _id: "x",
    _creationTime: 0,
    modelId: "anthropic/claude-fable-5.1",
    name: "Anthropic: Claude Fable 5.1",
    provider: "anthropic",
    contextLength: 1_000_000,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    price1mInput: 10,
    price1mOutput: 50,
    price1mCacheRead: 1,
    supportsTools: true,
    supportsReasoning: true,
    supportsStructuredOutputs: true,
    inCatalog: false,
    syncedAt: 0,
  });
  expect(spec).toEqual({
    id: "anthropic/claude-fable-5.1",
    name: "Anthropic: Claude Fable 5.1",
    contextLength: 1_000_000,
    inputModalities: ["text", "image"],
    supportsReasoning: true,
    price1mInput: 10,
    price1mOutput: 50,
    price1mCacheRead: 1,
  });
  // Absent fields stay absent rather than becoming undefined keys: the
  // seed is JSON, and Convex rejects an explicit undefined.
  expect("maxCompletionTokens" in spec).toBe(false);
  expect("price1mCacheWrite" in spec).toBe(false);
});

test("an organization starts with the whole catalog; a catalog model outside the base is on only when a row says so", () => {
  const all = defaultModels();
  expect(all.length).toBeGreaterThan(0);
  expect(all.some((m) => m.router || m.deprecated)).toBe(false);
  const base = all.slice(0, 3);
  const fourth = all[3];
  expect(allowedModels(new Set(), [], base).map((m) => m.id)).not.toContain(fourth.id);
  const swapped = allowedModels(new Set([base[0].id]), [], base, new Set([fourth.id])).map((m) => m.id);
  expect(swapped).toContain(fourth.id);
  expect(swapped).not.toContain(base[0].id);
});
