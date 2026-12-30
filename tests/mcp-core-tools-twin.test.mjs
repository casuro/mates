// The web app and Flue each hold a copy of the plugins' core tools, because
// each image is built from its own folder. The two must stay the same.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const code = (path) => {
  const text = readFileSync(new URL(path, import.meta.url), "utf8");
  return text.slice(text.indexOf("/**"));
};

test("the two copies of the core tools are the same", () => {
  expect(code("../apps/web/convex/lib/mcpCoreTools.ts")).toBe(code("../apps/agents/flue/src/mcp-core-tools.ts"));
});
