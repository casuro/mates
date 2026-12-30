import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "bun:test";

// A doc named in the code or in another doc (docs/<name>.md) is there to
// be read: by its path from the top, or from the file that names it.

const ROOT = join(import.meta.dir, "..");
const CITED = /(?<![\w/.-])(?:\.{1,2}\/)*(?:[\w-]+\/)*docs\/(?:[\w-]+\/)*[\w.-]+\.md\b/g;
// Other people's: a patch quotes the package it changes.
const SKIP = /\.(lock|patch|png|jpe?g|webp|mp4|ico|icns|svg|woff2?|bin)$/;

test("every doc that is cited is there", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0");
  const missing = [];
  for (const file of files) {
    if (!file || SKIP.test(file) || !existsSync(join(ROOT, file))) continue;
    // A name broken over two lines of a comment counts too.
    const text = readFileSync(join(ROOT, file), "utf8").replace(/-\n[ \t]*(?:\/\/|\*|#)?[ \t]*/g, "-");
    for (const [cited] of text.matchAll(CITED)) {
      if (!existsSync(join(ROOT, cited)) && !existsSync(join(ROOT, dirname(file), cited))) missing.push(`${file}: ${cited}`);
    }
  }
  expect(missing).toEqual([]);
});
