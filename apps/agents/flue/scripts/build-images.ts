// Makes the images the mates' computers and the apps' machines start from,
// in your account at the provider whose key is set (the first in
// src/sandboxes/providers/index.ts, or the one SANDBOX_PROVIDER names):
//
//   cd apps/agents/flue && bun run scripts/build-images.ts            both
//   cd apps/agents/flue && bun run scripts/build-images.ts desktop    one: desktop or app
//
// What is on them: src/sandboxes/images/recipe.ts. Run it again now and
// then, so that the browser does not fall behind, and when the starter's
// dependencies change; the new image takes the old one's place.
import "../src/env";
import { RECIPES } from "../src/sandboxes/images/recipe";
import { NO_PROVIDER, chosenProvider, type MachineKind } from "../src/sandboxes/providers";

const kinds = Object.keys(RECIPES) as MachineKind[];
const asked = process.argv.slice(2);
const unknown = asked.find((kind) => !kinds.includes(kind as MachineKind));

try {
  if (unknown) throw new Error(`There is no image "${unknown}"; it can be ${kinds.join(" or ")}`);
  const provider = chosenProvider();
  if (!provider) throw new Error(NO_PROVIDER);
  const makeImage = await provider.images();
  for (const kind of kinds.filter((one) => asked.length === 0 || asked.includes(one))) {
    const start = Date.now();
    const { image, build } = await makeImage(RECIPES[kind]);
    console.log(`Built ${image} at ${provider.name} (${build}) in ${Math.round((Date.now() - start) / 1000)}s`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
