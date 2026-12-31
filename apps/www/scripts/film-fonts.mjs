// The film is a set of finished pages in public/film. Their typefaces come from npm, and are put beside them here before the site runs.
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const font = (family, script) => at(`node_modules/@fontsource-variable/${family}/files/${family}-${script}-wght-normal.woff2`);

for (const [family, script, to] of [
  ["funnel-sans", "latin", "a/funnel-sans-latin-wght-normal.woff2"],
  ["funnel-sans", "latin-ext", "a/funnel-sans-latin-ext-wght-normal.woff2"],
  ["funnel-sans", "latin", "week/funnel.woff2"],
  ["funnel-sans", "latin", "mates/assets/funnel-sans-latin-wght-normal-zzU05adE.woff2"],
  ["funnel-sans", "latin-ext", "mates/assets/funnel-sans-latin-ext-wght-normal-CStSwzyf.woff2"],
  ["figtree", "latin", "voice/assets/figtree-latin-wght-normal-BotCrtXF.woff2"],
  ["figtree", "latin-ext", "voice/assets/figtree-latin-ext-wght-normal-BIPWKNyR.woff2"],
])
  copyFileSync(font(family, script), at(`public/film/${to}`));
