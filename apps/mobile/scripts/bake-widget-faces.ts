// Bakes the animals' faces for the widgets, which have little memory: each
// one's plain portrait, only as large as a widget draws it, under
// assets/characters/widget. targets/widgets/expo-target.config.js
// puts them in the widgets' own asset catalogue.
//
// Run from apps/mobile after bake-mascots.ts:  bun scripts/bake-widget-faces.ts
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { MATE_CHARACTERS } from "../src/lib/mate-look";

/** 64 points, on a screen with three pixels to each. */
const SIZE = 192;

const characters = resolve("assets/characters");
await mkdir(join(characters, "widget"), { recursive: true });
for (const { id } of MATE_CHARACTERS) {
  await sharp(join(characters, `${id}-neutral.png`))
    .resize(SIZE, SIZE)
    .png({ compressionLevel: 9 })
    .toFile(join(characters, "widget", `${id}.png`));
}
console.log(`baked ${MATE_CHARACTERS.length} faces into assets/characters/widget`);
