import { afterAll, expect, test } from "bun:test";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pushToGithub, scrub, startGithubPush } from "../apps/agents/flue/src/sandboxes/app-github.ts";

// The mirror of an app's code to its owner's GitHub
// (apps/agents/flue/src/sandboxes/app-github.ts):
// driven against a local bare repository standing in for GitHub, with a
// fake ticket and record. Each test has its own, so they run side by side.

const root = mkdtempSync(join(tmpdir(), "apps-github-test-"));
// git itself: macOS's /usr/bin/git looks it up again at every call.
const savedPath = process.env.PATH;
process.env.PATH = `${execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()}:${savedPath}`;
afterAll(() => {
  process.env.PATH = savedPath;
  rmSync(root, { recursive: true, force: true });
});

const TOKEN = "ghs_testtoken1234567890abcdef";
// Nothing here has to survive a power cut.
const env = { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsync", GIT_CONFIG_VALUE_0: "none", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const run = promisify(execFile);
const git = async (cwd, ...args) =>
  (await run("git", ["-c", "user.name=Test", "-c", "user.email=t@example.com", ...args], { cwd, env, encoding: "utf8" })).stdout.trim();

// Two empty repositories, copied for each test, with no upkeep of their own after a commit or a push.
const empty = join(root, "empty");
mkdirSync(empty);
await git(empty, "init", "-q", "--bare", "-b", "main", "--template=", "remote.git");
await git(empty, "init", "-q", "-b", "main", "--template=", "work");
for (const config of ["remote.git/config", "work/.git/config"]) {
  writeFileSync(join(empty, config), "[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n[receive]\n\tautogc = false\n[core]\n\tfsync = none\n", { flag: "a" });
}

let n = 0;
function world() {
  const dir = join(root, `w${n++}`);
  const work = join(dir, "work");
  const remote = join(dir, "remote.git");
  const tmp = join(dir, "tmp");
  cpSync(empty, dir, { recursive: true });
  mkdirSync(tmp);
  const commit = async (file, text) => {
    writeFileSync(join(work, file), text);
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", `change ${file}`);
    return readFileSync(join(work, ".git/refs/heads/main"), "utf8").trim();
  };
  const bundle = async () => {
    const path = join(dir, "repo.bundle");
    await git(work, "bundle", "create", "-q", path, "--all");
    return path;
  };
  const recorded = [];
  const deps = (ticket = {}) => ({
    ticket: async () => ({ bundleUrl: await bundle(), remoteUrl: remote, token: TOKEN, branch: "main", tags: [], ...ticket }),
    record: async (_appId, outcome) => void recorded.push(outcome),
    download: async (path) => new Uint8Array(readFileSync(path)),
    log: () => undefined,
    tmpRoot: tmp,
  });
  // A ref by its plain name is a file of its own here: read without starting git.
  const remoteHead = async (ref = "refs/heads/main") => (ref.includes("^") ? await git(remote, "rev-parse", ref) : readFileSync(join(remote, ref), "utf8").trim());
  return { work, remote, tmp, commit, deps, recorded, remoteHead };
}

test.concurrent("the first push fills an empty repository, a later commit follows, and nothing is left behind", async () => {
  const w = world();
  const first = await w.commit("README.md", "hello\n");
  const head = await w.commit("app.ts", "export {}\n");

  expect(await pushToGithub("app1", w.deps())).toEqual({ ok: true, commit: head });
  expect(await w.remoteHead()).toBe(head);
  expect(await git(w.remote, "rev-list", "--count", "main")).toBe("2");
  expect(await git(w.remote, "rev-list", "--max-parents=0", "main")).toBe(first);

  const next = await w.commit("app.ts", "export const x = 1;\n");
  expect(await pushToGithub("app1", w.deps())).toEqual({ ok: true, commit: next });
  expect(await w.remoteHead()).toBe(next);
  expect(w.recorded).toEqual([{ ok: true, commit: head }, { ok: true, commit: next }]);
  expect(readdirSync(w.tmp)).toEqual([]);
});

test.concurrent("a change made on GitHub stops the mirror as diverged, and is never forced over", async () => {
  const w = world();
  await w.commit("README.md", "hello\n");
  await pushToGithub("app2", w.deps());

  // Someone pushes to GitHub directly.
  const other = join(w.tmp, "..", "other");
  await git(w.tmp, "clone", "-q", w.remote, other);
  writeFileSync(join(other, "theirs.txt"), "theirs\n");
  await git(other, "add", "-A");
  await git(other, "commit", "-q", "-m", "theirs");
  await git(other, "push", "-q", "origin", "main");
  const theirs = await git(other, "rev-parse", "HEAD");

  await w.commit("app.ts", "ours\n");
  expect(await pushToGithub("app2", w.deps())).toEqual({ ok: false, diverged: true });
  expect(await w.remoteHead()).toBe(theirs);
  expect(w.recorded.at(-1)).toEqual({ ok: false, diverged: true });
  expect(readdirSync(w.tmp)).toEqual([]);
});

test.concurrent("release tags are made as the release job's annotated tags, and a second push makes the same ones", async () => {
  const w = world();
  const one = await w.commit("README.md", "v1\n");
  const two = await w.commit("README.md", "v2\n");
  const tags = [
    { name: "release-1", commit: one, message: "Release 1" },
    { name: "release-2", commit: two, message: "Release 2" },
  ];
  expect((await pushToGithub("app3", w.deps({ tags }))).ok).toBe(true);
  expect(await w.remoteHead("refs/tags/release-1^{commit}")).toBe(one);
  expect(await git(w.remote, "cat-file", "-t", "release-2")).toBe("tag");
  expect(await git(w.remote, "for-each-ref", "--format=%(taggername) %(contents:subject)", "refs/tags/release-2")).toBe("Mates Release 2");
  const tagObject = await w.remoteHead("refs/tags/release-2");

  await w.commit("app.ts", "more\n");
  expect((await pushToGithub("app3", w.deps({ tags }))).ok).toBe(true);
  expect(await w.remoteHead("refs/tags/release-2")).toBe(tagObject);

  // A tag moved on GitHub is reported as an error, not moved back.
  await git(w.remote, "tag", "-f", "release-1", two);
  const moved = await pushToGithub("app3", w.deps({ tags }));
  expect(moved.ok).toBe(false);
  expect(moved.diverged).toBeUndefined();
  expect(moved.error).toContain("release tags");
  expect(await w.remoteHead("refs/tags/release-1")).toBe(two);
});

test.concurrent("a failed push is recorded as a sentence without the token", async () => {
  const w = world();
  await w.commit("README.md", "hello\n");
  const outcome = await pushToGithub("app4", w.deps({ remoteUrl: `${w.remote}-missing/${TOKEN}` }));
  expect(outcome.ok).toBe(false);
  expect(outcome.error).toStartWith("The push to GitHub failed:");
  expect(outcome.error).not.toContain(TOKEN);
  expect(JSON.stringify(w.recorded)).not.toContain(TOKEN);
  expect(readdirSync(w.tmp)).toEqual([]);

  expect(scrub(`fatal: could not read from ${TOKEN}`, TOKEN)).toBe("fatal: could not read from [redacted]");
});

test.concurrent("a skip stops quietly, without recording anything", async () => {
  const w = world();
  const deps = { ...w.deps(), ticket: async () => ({ skip: "stopped" }) };
  expect(await pushToGithub("app5", deps)).toEqual({ skip: "stopped" });
  expect(w.recorded).toEqual([]);
});

test.concurrent("pushes for one app run one at a time, and a burst during one makes exactly one more", async () => {
  const w = world();
  await w.commit("README.md", "hello\n");
  let tickets = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const base = w.deps();
  const deps = {
    ...base,
    ticket: async (appId) => {
      tickets += 1;
      if (tickets === 1) await gate;
      return base.ticket(appId);
    },
  };
  const first = startGithubPush("app6", deps);
  for (let i = 0; i < 5; i += 1) await startGithubPush("app6", deps);
  release();
  await first;
  expect(tickets).toBe(2);
  expect(w.recorded).toHaveLength(2);
});
