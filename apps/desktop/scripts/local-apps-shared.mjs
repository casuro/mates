// What an app built on this Mac shares with one built in Casuro's cloud: the builder's prompt, the design notes and the
// starter, all kept in apps/agents/flue. This writes the desktop app's copy of them, as two files:
//
//   electron/local-apps/shared.json    { prompt, review, locked, forbidden, notes: { name: text } }
//   electron/local-apps/starter.json   { path: text }, one file because electron-builder leaves dotfiles such as .gitignore out
//
//   bun scripts/local-apps-shared.mjs        after a change there; tests/desktop-local-shared.test.mjs fails until then

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { builderPrompt, reviewBrief } from "../../agents/flue/src/app-builder/prompt.ts";
import { FORBIDDEN_FILES, PLATFORM_FILE_VERSIONS } from "../../agents/flue/src/sandboxes/platform-files.ts";

const flue = path.resolve(import.meta.dirname, "../../agents/flue"), to = path.resolve(import.meta.dirname, "../electron/local-apps");

/** Every file of the starter that is part of it: what git has or would take, so nothing installed or built there. */
function starter() {
  const dir = path.join(flue, "template-app");
  const names = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z", "."], { cwd: dir, encoding: "utf8" }).split("\0").filter((n) => n && fs.existsSync(path.join(dir, n)));
  return Object.fromEntries([...new Set(names)].sort().map((n) => {
    const bytes = fs.readFileSync(path.join(dir, n)), text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) throw new Error(`${n} is not text: starter.json cannot hold it.`);
    return [n, text];
  }));
}

/** The files, by name, as they should be. */
export function copies() {
  const notes = path.join(flue, "design-references/refero");
  const shared = {
    prompt: builderPrompt({ where: "mac", shared: true, design: "design-notes" }),
    review: reviewBrief("mac"),
    locked: Object.keys(PLATFORM_FILE_VERSIONS),
    forbidden: FORBIDDEN_FILES,
    notes: Object.fromEntries(fs.readdirSync(notes).sort().map((n) => [n, fs.readFileSync(path.join(notes, n), "utf8")])),
  };
  return Object.fromEntries(Object.entries({ "shared.json": shared, "starter.json": starter() }).map(([n, v]) => [n, `${JSON.stringify(v, null, 1)}\n`]));
}

if (import.meta.main) for (const [name, text] of Object.entries(copies())) fs.writeFileSync(path.join(to, name), text);
