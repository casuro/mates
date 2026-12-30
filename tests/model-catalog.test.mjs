import { expect, test } from "bun:test";
import { MODEL_CATALOG, getCatalogModel } from "../apps/web/convex/lib/ai/catalog.ts";
import { REGISTRY } from "../apps/web/convex/lib/ai/registry.ts";

// Models OpenRouter no longer serves are removed from the catalog: on
// 2026-12-03 their endpoints lists were empty and a call answered 404 "no
// provider serves this model anymore".
const UNSERVED = [
  "google/gemini-2.5-flash",
  "google/gemini-2.5-pro",
  "inception/mercury-2.5",
  "openai/gpt-3.5-turbo",
];

test("models nothing serves any more are not in the catalog", () => {
  for (const id of UNSERVED) expect(getCatalogModel(id)).toBeUndefined();
});

test("every registry default is a catalog model", () => {
  const ids = new Set(MODEL_CATALOG.map((m) => m.id));
  for (const group of REGISTRY) for (const site of group.sites) expect(ids.has(site.defaultModel)).toBe(true);
});
