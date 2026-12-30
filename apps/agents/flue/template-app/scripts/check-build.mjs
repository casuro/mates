// Builds the app the way a release does: with none of its variables. A
// release builds the image with no database and no secrets, so a page that
// reads data while it is built (a social picture, a sitemap, a page that is
// not dynamic) fails there and only there. next build reads .env.local by
// itself, so each variable it holds is set to empty here, which Next.js
// keeps over the file's value: the build sees what a release's sees. Like a
// release's, it leaves the types to the step that checks them (typecheck).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

/** The names .env.local sets, to be emptied for the build. */
export function envNames(text) {
  const names = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
}

const file = ".env.local";
const emptied = Object.fromEntries((existsSync(file) ? envNames(readFileSync(file, "utf8")) : []).map((name) => [name, ""]));
const result = spawnSync("node_modules/.bin/next", ["build"], {
  stdio: "inherit",
  env: { ...process.env, ...emptied, CASURO_TYPES_CHECKED: "1" },
});
if (result.status !== 0) {
  console.error(
    "\nThe build failed with no variables set, as a release builds. If it says a variable is not set, a page or route reads it while it is built: make that page render per request (export const dynamic = \"force-dynamic\", or call getVisitor()).",
  );
  process.exit(result.status ?? 1);
}
