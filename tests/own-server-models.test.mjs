import { expect, test } from "bun:test";
import { DEFAULT_MODEL, EDITION_MODELS } from "../apps/web/convex/lib/ai/editionModels.ts";
import { MODEL_CATALOG, getCatalogModel } from "../apps/web/convex/lib/ai/catalog.ts";
import { offeredModels, startsOn } from "../apps/web/convex/lib/ai/dynamicModels.ts";
import { firstRunnable, savedModel } from "../apps/web/convex/lib/ai/modelAccess.ts";
import { REGISTRY } from "../apps/web/convex/lib/ai/registry.ts";
import { DEFAULT_MATE_MODEL, EXECUTIVE_ASSISTANT } from "../apps/web/convex/mates/defaults.ts";
import { filterModels } from "../apps/web/src/components/kokonutui/ai-model-selector.tsx";

// The models of a server of one's own: everything OpenRouter serves that can
// use tools, newest first, and no Auto-mate, which is the hosted product's.

const DAY = 86_400_000;
const row = (modelId, day = 0, fields = {}) => ({
  modelId, name: `Maker: ${modelId.split("/")[1]}`, provider: modelId.split("/")[0], inputModalities: ["text"], outputModalities: ["text"],
  price1mInput: 1, price1mOutput: 2, supportsTools: true, supportsReasoning: false, supportsStructuredOutputs: true, inCatalog: false, releasedAt: Date.UTC(2026, 5, 1) + day * DAY, ...fields,
});
const ids = (list) => list.map((m) => m.id);

test("the router is not there, and what was saved with it runs on the default", () => {
  expect(MODEL_CATALOG.some((m) => m.router || m.id.startsWith("casuro/"))).toBe(false);
  expect(savedModel("casuro/auto")).toBe(DEFAULT_MODEL);
  expect(savedModel(undefined)).toBe(DEFAULT_MODEL);
  expect(savedModel("openai/gpt-x")).toBe("openai/gpt-x");
  expect(DEFAULT_MATE_MODEL).toBe(DEFAULT_MODEL);
  expect(EXECUTIVE_ASSISTANT.model).toBe(DEFAULT_MODEL);
  expect(getCatalogModel(DEFAULT_MODEL)).toEqual(EDITION_MODELS[0]);
  for (const site of REGISTRY.flatMap((group) => group.sites)) expect(site.defaultModel).not.toStartWith("casuro/");
});

test("what is on from the start: it answers in words and can use tools", () => {
  expect(startsOn(row("newcomer/seer-1"))).toBe(true);
  expect(startsOn(row("newcomer/seer-1:free"))).toBe(true);
  expect(startsOn(row("newcomer/mute", 0, { supportsTools: false }))).toBe(false);
  expect(startsOn(row("newcomer/song", 0, { outputModalities: ["text", "audio"] }))).toBe(false);
  expect(startsOn(row("newcomer/drawer", 0, { outputModalities: ["image"] }))).toBe(false);
  for (const id of ["openai/gpt-6:batch", "openrouter/auto", "~anthropic/claude-sonnet-latest"]) expect(startsOn(row(id))).toBe(false);
});

test("the default first, then by maker, the newest of each family before the older ones", () => {
  const rows = [row("zeta/one-1"), row("anthropic/claude-opus-5.5", 10), row("anthropic/claude-opus-5.6", 90), row(DEFAULT_MODEL, 80), row("alpha/two-2", 1)];
  const list = offeredModels(rows, new Map());
  expect(ids(list)).toEqual([DEFAULT_MODEL, "anthropic/claude-opus-5.6", "anthropic/claude-opus-5.5", "alpha/two-2", "zeta/one-1"]);
  expect(ids(list.filter((m) => m.older))).toEqual(["anthropic/claude-opus-5.5"]);
  expect(ids(offeredModels(rows, new Map([["zeta/one-1", false]])))).not.toContain("zeta/one-1");
});

test("a picker shows the older ones once they are searched for, or chosen", () => {
  const list = offeredModels([row("anthropic/claude-opus-5.5", 10), row("anthropic/claude-opus-5.6", 90)], new Map()).map((m) => ({ id: m.id, name: m.label, maker: "Anthropic", efforts: [], older: m.older }));
  expect(ids(filterModels(list, ""))).toEqual(["anthropic/claude-opus-5.6"]);
  expect(ids(filterModels(list, "", "anthropic/claude-opus-5.5"))).toEqual(["anthropic/claude-opus-5.6", "anthropic/claude-opus-5.5"]);
  expect(ids(filterModels(list, "opus"))).toEqual(["anthropic/claude-opus-5.6", "anthropic/claude-opus-5.5"]);
});

test("with the wanted model switched off, one that is allowed runs, never a router", () => {
  const allowed = new Map(offeredModels([row("alpha/two-2")], new Map()).map((m) => [m.id, m]));
  expect(firstRunnable(allowed, { requires: ["tools"], minimumTier: "economy" }, ["gone/model"])).toBe("alpha/two-2");
});
