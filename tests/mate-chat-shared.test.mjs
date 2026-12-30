import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// apps/web/src/lib/mate-chat is read by two standalone apps, the web app and
// the iPhone app, each with its own node_modules. A file there may import at
// run time only from the folder itself, and types only from the folder or a
// package (its README.md says why). This reads every import and export-from
// in the folder and holds them to that.

const dir = join(import.meta.dir, "../apps/web/src/lib/mate-chat");
const files = readdirSync(dir).filter((name) => /\.tsx?$/.test(name));

const STATEMENT = /^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+["']([^"']+)["']/gm;
const SIDE_EFFECT = /^\s*import\s+["']([^"']+)["']/gm;
const DYNAMIC = /\b(?:import|require)\s*\(\s*["']([^"']+)["']/g;

/** Every module a file names, and whether the statement is erased at build. */
function imports(source) {
  const found = [];
  for (const [, , typeOnly, from] of source.matchAll(STATEMENT)) found.push({ from, typeOnly: Boolean(typeOnly) });
  for (const [, from] of source.matchAll(SIDE_EFFECT)) found.push({ from, typeOnly: false });
  for (const [, from] of source.matchAll(DYNAMIC)) found.push({ from, typeOnly: false });
  return found;
}

const sibling = (from) => /^\.\/[^/]+$/.test(from);
const pkg = (from) => /^(@[a-z0-9-]+\/)?[a-z0-9-][a-z0-9-.]*(\/.*)?$/.test(from) && !from.startsWith("@/");

test("the shared folder holds the files the phone reads", () => {
  expect(files).toEqual(expect.arrayContaining(["project-transcript.ts", "steps.ts", "tool-facts.ts", "transcript.ts"]));
});

test.each(files)("%s imports only what both apps resolve the same way", (name) => {
  const broken = imports(readFileSync(join(dir, name), "utf8")).filter(
    ({ from, typeOnly }) => !(sibling(from) || (typeOnly && pkg(from))),
  );
  expect(broken).toEqual([]);
});

test("the white-cutter, which the phone reads too, imports nothing", () => {
  expect(imports(readFileSync(join(import.meta.dir, "../apps/web/src/lib/white-cut.ts"), "utf8"))).toEqual([]);
});

test("the check itself tells the allowed from the forbidden", () => {
  const sample = [
    'import type { A } from "@flue/react";',
    'import { b } from "./transcript";',
    'import { c } from "@/lib/utils";',
    'import { d } from "react";',
    'import type { E } from "../run-lanes";',
    'export { f } from "./steps";',
    'const g = await import("convex/react");',
  ].join("\n");
  const verdicts = imports(sample).map(({ from, typeOnly }) => [from, sibling(from) || (typeOnly && pkg(from))]);
  expect(verdicts).toEqual([
    ["@flue/react", true],
    ["./transcript", true],
    ["@/lib/utils", false],
    ["react", false],
    ["../run-lanes", false],
    ["./steps", true],
    ["convex/react", false],
  ]);
});
