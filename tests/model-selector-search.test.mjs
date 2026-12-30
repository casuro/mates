import { describe, expect, test } from "bun:test";
import { filterModels } from "../apps/web/src/components/kokonutui/ai-model-selector.tsx";

// The search at the top of the model panel, shared by every composer.
const models = [
  { id: "casuro/auto", name: "Mates Auto", maker: "Mates", efforts: [] },
  { id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash", maker: "Z.ai", efforts: [] },
  { id: "x-ai/grok-4.6", name: "Grok 4.6", maker: "xAI", efforts: [] },
  { id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6", maker: "Anthropic", efforts: [] },
  { id: "anthropic/claude-haiku-4.5", name: "Claude Haiku 4.5", maker: "Anthropic", efforts: [] },
];
const ids = (list) => list.map((m) => m.id);

describe("model search", () => {
  test("an empty search keeps every model, in order, Auto first", () => {
    expect(ids(filterModels(models, ""))).toEqual(ids(models));
    expect(ids(filterModels(models, "   "))).toEqual(ids(models));
  });

  test("matches the name, ignoring case, spaces and dots", () => {
    expect(ids(filterModels(models, "sonnet"))).toEqual(["anthropic/claude-sonnet-4.6"]);
    expect(ids(filterModels(models, "claude son"))).toEqual(["anthropic/claude-sonnet-4.6"]);
    expect(ids(filterModels(models, "glm53"))).toEqual(["z-ai/glm-5.3-flash"]);
  });

  test("matches the maker", () => {
    expect(ids(filterModels(models, "anthropic"))).toEqual([
      "anthropic/claude-sonnet-4.6",
      "anthropic/claude-haiku-4.5",
    ]);
    expect(ids(filterModels(models, "x-ai"))).toEqual(["x-ai/grok-4.6"]);
  });

  test("nothing matching gives an empty list", () => {
    expect(filterModels(models, "llama")).toEqual([]);
  });
});
