import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXCLUDED, MAIL, NAME, createGit } from "../apps/desktop/electron/local-apps/git.cjs";

// The history of an app on this Mac, with the git of the computer the test runs on standing in for ours.

const mac = process.platform === "darwin";
const bin = mac ? execFileSync("/usr/bin/xcrun", ["-f", "git"], { encoding: "utf8" }).trim() : "";
const git = createGit({ kit: { paths: () => ({ git: bin, gitCore: path.join(path.dirname(path.dirname(bin)), "libexec", "git-core") }) } });
/** A test with an app of its own, so that they can go at once. */
const withApp = (act) => async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mates git-"))), app = path.join(dir, "code");
  const put = (name, text, to = app) => { fs.mkdirSync(path.dirname(path.join(to, name)), { recursive: true }); fs.writeFileSync(path.join(to, name), text); };
  const has = (name, to = app) => fs.readFileSync(path.join(to, name), "utf8");
  try { put("a.txt", "one\n"); await git.init(app); await act({ dir, app, put, has }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test("commits are signed, and files left out, as by the builder in the cloud", () => {
  const cloud = ["project.ts", "app-project.ts"].map((file) => fs.readFileSync(path.join(import.meta.dir, "../apps/agents/flue/src/sandboxes", file), "utf8")).join("\n");
  expect(cloud).toContain(`-c user.name="\${PRODUCT_NAME} builder" -c user.email="\${BUILDER_EMAIL}"`);
  expect(cloud).toContain(`const ALWAYS_EXCLUDED = ${JSON.stringify(EXCLUDED).replaceAll('","', '", "')}`);
});

test.concurrent.if(mac)("a save has the person in it, and never a secret or a hook", withApp(async ({ dir, app, put }) => {
  put(".env.local", "SECRET=1"); put("node_modules/x/i.js", ""); put("b é.txt", "b");
  put(".git/hooks/pre-commit", `#!/bin/sh\ntouch '${dir}/ran'\nexit 1\n`); fs.chmodSync(path.join(app, ".git/hooks/pre-commit"), 0o755);
  expect(await git.changed(app)).toEqual(["b é.txt"]);
  const saved = await git.commit(app, { message: "Add b\n\nDone: it is there.", by: { name: "Lena", email: "lena@example.com" } });
  expect(saved.files).toEqual(["b é.txt"]);
  const [last, first] = await git.log(app);
  expect(last).toMatchObject({ sha: saved.sha, parents: [first.sha], message: "Add b\n\nDone: it is there.\n\nCo-Authored-By: Lena <lena@example.com>" });
  expect(Math.abs(Date.now() - last.at)).toBeLessThan(60_000);
  expect(fs.existsSync(path.join(dir, "ran"))).toBe(false);
  expect(await git.commit(app, { message: "Nothing" })).toBe(null);
}));

test.concurrent.if(mac)("a history goes to another copy and back, and two lines come together", withApp(async ({ dir, app, put, has }) => {
  const file = path.join(dir, "app.bundle"), there = path.join(dir, "there");
  const { sha } = await git.bundle(app, file);
  expect(await git.clone(there, file)).toBe(sha);
  put("theirs.txt", "t", there); const theirs = await git.commit(there, { message: "Theirs" });
  await git.bundle(there, file);
  expect(await git.has(app, theirs.sha)).toBe(false);
  expect(await git.fetch(app, file)).toBe(theirs.sha);
  expect(await git.head(app)).toBe(sha);
  expect(await git.contains(app, sha, theirs.sha)).toBe(true);
  expect(await git.contains(app, theirs.sha, sha)).toBe(false);
  put("mine.txt", "m");
  await expect(git.merge(app, theirs.sha)).rejects.toThrow("not saved");
  const mine = await git.commit(app, { message: "Mine" });
  await expect(git.forward(app, theirs.sha)).rejects.toThrow();
  const both = await git.merge(app, theirs.sha);
  expect(both.merged).toBe(true);
  expect((await git.log(app))[0].parents).toEqual([mine.sha, theirs.sha]);
  expect([has("mine.txt"), has("theirs.txt")]).toEqual(["m", "t"]);
  await git.bundle(app, file); await git.fetch(there, file); await git.forward(there, both.sha);
  expect(await git.head(there)).toBe(both.sha);
}));

test.concurrent.if(mac)("a conflict waits until its marks are gone, or is given up", withApp(async ({ dir, app, put, has }) => {
  const file = path.join(dir, "app.bundle"), there = path.join(dir, "there");
  await git.bundle(app, file); await git.clone(there, file);
  put("a.txt", "theirs\n", there); const theirs = await git.commit(there, { message: "Theirs" });
  put("a.txt", "mine\n"); const mine = await git.commit(app, { message: "Mine" });
  await git.bundle(there, file); await git.fetch(app, file);
  expect(await git.merge(app, theirs.sha)).toEqual({ conflicts: ["a.txt"] });
  await git.abort(app);
  expect([has("a.txt"), await git.head(app), await git.merging(app)]).toEqual(["mine\n", mine.sha, false]);
  await git.merge(app, theirs.sha);
  await expect(git.commit(app, { message: "Too early" })).rejects.toThrow("a.txt");
  put("a.txt", "both\n");
  expect(await git.conflicts(app)).toEqual([]);
  const done = await git.commit(app, { message: "Both" });
  expect((await git.log(app))[0]).toMatchObject({ sha: done.sha, parents: [mine.sha, theirs.sha] });
}));

test.concurrent.if(mac)("an earlier version comes back as a new one on top", withApp(async ({ app, put, has }) => {
  const [{ sha: first }] = await git.log(app);
  put("a.txt", "two\n"); put("new.txt", "n"); const second = await git.commit(app, { message: "Second" });
  const back = await git.restore(app, first);
  expect(has("a.txt")).toBe("one\n");
  expect(fs.existsSync(path.join(app, "new.txt"))).toBe(false);
  expect((await git.log(app))[0]).toMatchObject({ sha: back.sha, parents: [second.sha] });
  expect(await git.restore(app, first)).toBe(null);
  expect(await git.read(app, second.sha, "new.txt")).toBe("n");
  expect(await git.read(app, first, "new.txt")).toBe(null);
  await expect(git.restore(app, "--help")).rejects.toThrow("full number");
}));
