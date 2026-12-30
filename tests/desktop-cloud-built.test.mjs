import { expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as source from "../apps/desktop/scripts/cloud-clients.mjs";
import { build } from "../apps/desktop/node_modules/vite/dist/node/index.js";

// The one file the app reads for Mates Cloud, built here in memory with the app's own config.
setDefaultTimeout(60_000);
const app = fileURLToPath(new URL("../apps/desktop", import.meta.url));
const made = await build({ root: app, configFile: path.join(app, "vite.cloud.config.mts"), logLevel: "silent", build: { write: false } });
const [chunk] = [made].flat().flatMap((o) => o.output), files = Object.keys(chunk.modules);
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const flat = (text) => text.replace(/\s+/g, " ");

test("it has everything the source has, needs nothing beside it, and draws nothing", () => {
  expect([...chunk.exports].sort()).toEqual(Object.keys(source).sort());
  expect([...chunk.imports, ...chunk.dynamicImports].filter((id) => !id.startsWith("node:"))).toEqual([]);
  expect(files.filter((id) => /\.tsx$|node_modules\/(react|react-dom|next)\//.test(id))).toEqual([]);
});

test("every package in it is in THIRD_PARTY_NOTICES.md with its licence", () => {
  const notices = read(path.join(app, "THIRD_PARTY_NOTICES.md")), packages = new Map(), missing = [];
  for (const id of files) {
    const at = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id);
    if (at) packages.set(at[2], [...(packages.get(at[2]) ?? [at[1]]), id]);
  }
  expect(packages.size).toBeGreaterThan(0);
  for (const [name, [dir, ...its]] of packages) {
    const part = notices.split(/^(?=##)/m).find((p) => p.startsWith(`### ${name}\n`));
    if (!part) { missing.push(name); continue; }
    // Its own licence, and that of any work it carries: named at the top of the source, or in a file beside it.
    const carried = its.map((id) => id.replace("/dist/esm/", "/src/").replace(/\.js$/, ".ts")).filter((f) => f.includes("/src/")).flatMap((f) => [read(f).slice(0, 600), f.includes("/vendor/") && path.basename(f) === "index.ts" ? read(path.join(path.dirname(f), "LICENSE")) : ""]);
    for (const text of [read(path.join(dir, "LICENSE")), ...carried])
      // A year or a mark follows the word where somebody is named, and not in the licence's own sentences.
      for (const [line] of text.matchAll(/Copyright (?:\(c\) |\d{4} |(?!License)[A-Z])[^\n]*/g)) if (!flat(part).includes(flat(line).trim())) missing.push(`${name}: ${line}`);
    const licence = JSON.parse(read(path.join(dir, "package.json"))).license;
    if (!flat(part).includes({ "Apache-2.0": "Apache License 2.0", MIT: "MIT License", ISC: "ISC License" }[licence] ?? licence)) missing.push(`${name}: ${licence}`);
  }
  expect(missing).toEqual([]);
  if (/Apache License 2\.0/.test(notices)) expect(notices).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
});
