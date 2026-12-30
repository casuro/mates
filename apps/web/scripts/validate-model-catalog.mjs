/**
 * Verify every model id in convex/lib/ai/catalog.ts actually exists on
 * OpenRouter, and that every registry default points at a catalogued model.
 *
 * A bad slug fails at call time inside a background job, where nobody sees it,
 * so check this whenever the catalog or a default changes:
 *
 *   bun run scripts/validate-model-catalog.mjs
 *
 * This caught openai/gpt-4-1106-preview, which exists on api.openai.com but not
 * on OpenRouter.
 */
import { readFileSync } from "node:fs";

const catalog = readFileSync("convex/lib/ai/catalog.ts", "utf8");
const registry = readFileSync("convex/lib/ai/registry.ts", "utf8");

const catalogIds = [...catalog.matchAll(/^\s{4}id: "([^"]+)"/gm)].map((m) => m[1]);
const defaults = [...registry.matchAll(/defaultModel: "([^"]+)"/g)].map((m) => m[1]);

if (catalogIds.length === 0) {
  console.error("Could not parse any model ids from the catalog");
  process.exit(1);
}

const res = await fetch("https://openrouter.ai/api/v1/models");
if (!res.ok) {
  console.error(`Could not reach OpenRouter: ${res.status}`);
  process.exit(1);
}
const available = new Set((await res.json()).data.map((m) => m.id));

let failed = false;

for (const id of catalogIds) {
  if (!available.has(id)) {
    console.error(`MISSING on OpenRouter: ${id}`);
    failed = true;
  }
}

for (const id of new Set(defaults)) {
  if (!catalogIds.includes(id)) {
    console.error(`Registry default not in catalog: ${id}`);
    failed = true;
  }
}

if (failed) process.exit(1);
console.log(
  `OK - ${catalogIds.length} catalog models exist on OpenRouter, ` +
    `${new Set(defaults).size} distinct registry defaults all catalogued.`
);
