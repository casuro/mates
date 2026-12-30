// Makes the app's icon and its splash pictures from the Mates icon
// (assets/brand/mates-icon.png).
// - assets/images/icon.png: at the 1024px the App Store asks for and
//   flattened onto white, since iOS refuses an icon with transparency;
// - assets/images/splash-icon.png and splash-icon-dark.png: the icon with
//   round corners, on the splash's own background.
//
// Run from apps/mobile after a change to the icon:  bun scripts/brand-icons.ts
import { resolve } from "node:path";
import sharp from "sharp";

const icon = resolve("assets/brand/mates-icon.png");
await sharp(icon).resize(1024, 1024).flatten({ background: "#ffffff" }).png().toFile(resolve("assets/images/icon.png"));

const corners = Buffer.from('<svg width="256" height="256"><rect width="256" height="256" rx="57"/></svg>');
for (const file of ["splash-icon.png", "splash-icon-dark.png"]) {
  await sharp(icon).resize(256, 256).ensureAlpha().composite([{ input: corners, blend: "dest-in" }]).png().toFile(resolve("assets/images", file));
}
console.log("made the icon and the splash pictures in assets/images");
