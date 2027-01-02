import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { copies } from "../apps/desktop/scripts/local-apps-shared.mjs";
import { turnCommitMessage } from "../apps/agents/flue/src/sandboxes/app-project.ts";

const require = createRequire(import.meta.url), here = path.resolve(import.meta.dir, "../apps/desktop/electron/local-apps");
const { shared, starter, writeStarter } = require(path.join(here, "shared.cjs")), { commitMessage } = require(path.join(here, "builder.cjs"));

test("the desktop's copy of the prompt, the notes and the starter is the server's: run bun scripts/local-apps-shared.mjs in apps/desktop", () => {
  for (const [name, text] of Object.entries(copies())) expect(fs.readFileSync(path.join(here, name), "utf8") === text).toBe(true);
});

test("the starter is written whole, dotfiles too, and only into an empty folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-starter-"));
  try {
    writeStarter(dir);
    for (const name of [".gitignore", "bun.lock", "AGENTS.md", "src/casuro/signature.ts"]) expect(fs.readFileSync(path.join(dir, name), "utf8")).toBe(starter()[name]);
    expect(Object.keys(starter()).some((n) => n.startsWith("node_modules/") || n.startsWith(".next/") || /^\.env/.test(n))).toBe(false);
    expect(() => writeStarter(dir)).toThrow("already");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the prompt on a Mac says what needs the cloud, offers nothing only the cloud has, and names no service of ours", () => {
  const { prompt, review } = shared();
  expect(prompt).toContain("What only works in the cloud");
  for (const tool of ["save_playbook", "put_code_on_github", "set_cover", "save_data_model", "restart_preview", "web_fetch", "/home/user"]) expect(prompt).not.toContain(tool);
  expect(`${prompt}${review}`).not.toMatch(/e2b|convex|flue|openrouter|tigris|neon|fly\.io|railway|undefined|\u2014/i);
});

test("a version is named as on the server", () => {
  const long = `Make  a list\n${"of many things ".repeat(12)}`;
  for (const [asked, done, person] of [["Add a page", "Added it.", { name: "Ada <x>", email: "ada@example.com" }], [long, "", null], ["", null, { name: "", email: "b@example.com" }], ["x", " y ", { email: "none" }]]) {
    expect(commitMessage({ asked, done, person })).toBe(turnCommitMessage({ asked, done, coAuthor: person }));
  }
});
