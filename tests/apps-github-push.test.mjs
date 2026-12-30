import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pushToGithub, scrub, startGithubPush } from "../apps/agents/flue/src/sandboxes/app-github.ts";

// The mirror of an app's code to its owner's GitHub
// (apps/agents/flue/src/sandboxes/app-github.ts):
// driven against a local bare repository standing in for GitHub, with a
// fake ticket and record.

const root = mkdtempSync(join(tmpdir(), "apps-github-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TOKEN = "ghs_testtoken1234567890abcdef";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.com", ...args], { cwd, env, encoding: "utf8" }).trim();

let n = 0;
function world() {
  const dir = join(root, `w${n++}`);
  const work = join(dir, "work");
  const remote = join(dir, "remote.git");
  const tmp = join(dir, "tmp");
  for (const d of [work, tmp]) execFileSync("mkdir", ["-p", d]);
  git(dir, "init", "-q", "--bare", "-b", "main", remote);
  git(dir, "init", "-q", "-b", "main", work);
  const commit = (file, text) => {
    writeFileSync(join(work, file), text);
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", `change ${file}`);
    return git(work, "rev-parse", "HEAD");
  };
  const bundle = () => {
    const path = join(dir, "repo.bundle");
    git(work, "bundle", "create", "-q", path, "--all");
    return path;
  };
  const recorded = [];
  const deps = (ticket = {}) => ({
    ticket: async () => ({ bundleUrl: bundle(), remoteUrl: remote, token: TOKEN, branch: "main", tags: [], ...ticket }),
    record: async (_appId, outcome) => void recorded.push(outcome),
    download: async (path) => new Uint8Array(readFileSync(path)),
    log: () => undefined,
    tmpRoot: tmp,
  });
  const remoteHead = (ref = "refs/heads/main") => git(remote, "rev-parse", ref);
  return { work, remote, tmp, commit, deps, recorded, remoteHead };
}

test("the first push fills an empty repository, a later commit follows, and nothing is left behind", async () => {
  const w = world();
  const first = w.commit("README.md", "hello\n");
  w.commit("app.ts", "export {}\n");
  const head = git(w.work, "rev-parse", "HEAD");

  expect(await pushToGithub("app1", w.deps())).toEqual({ ok: true, commit: head });
  expect(w.remoteHead()).toBe(head);
  expect(git(w.remote, "rev-list", "--count", "main")).toBe("2");
  expect(git(w.remote, "rev-list", "--max-parents=0", "main")).toBe(first);

  const next = w.commit("app.ts", "export const x = 1;\n");
  expect(await pushToGithub("app1", w.deps())).toEqual({ ok: true, commit: next });
  expect(w.remoteHead()).toBe(next);
  expect(w.recorded).toEqual([{ ok: true, commit: head }, { ok: true, commit: next }]);
  expect(readdirSync(w.tmp)).toEqual([]);
});

test("a change made on GitHub stops the mirror as diverged, and is never forced over", async () => {
  const w = world();
  w.commit("README.md", "hello\n");
  await pushToGithub("app2", w.deps());

  // Someone pushes to GitHub directly.
  const other = join(w.tmp, "..", "other");
  git(w.tmp, "clone", "-q", w.remote, other);
  writeFileSync(join(other, "theirs.txt"), "theirs\n");
  git(other, "add", "-A");
  git(other, "commit", "-q", "-m", "theirs");
  git(other, "push", "-q", "origin", "main");
  const theirs = git(other, "rev-parse", "HEAD");

  w.commit("app.ts", "ours\n");
  expect(await pushToGithub("app2", w.deps())).toEqual({ ok: false, diverged: true });
  expect(w.remoteHead()).toBe(theirs);
  expect(w.recorded.at(-1)).toEqual({ ok: false, diverged: true });
  expect(readdirSync(w.tmp)).toEqual([]);
});

test("release tags are made as the release job's annotated tags, and a second push makes the same ones", async () => {
  const w = world();
  const one = w.commit("README.md", "v1\n");
  const two = w.commit("README.md", "v2\n");
  const tags = [
    { name: "release-1", commit: one, message: "Release 1" },
    { name: "release-2", commit: two, message: "Release 2" },
  ];
  expect((await pushToGithub("app3", w.deps({ tags }))).ok).toBe(true);
  expect(w.remoteHead("refs/tags/release-1^{commit}")).toBe(one);
  expect(git(w.remote, "cat-file", "-t", "release-2")).toBe("tag");
  expect(git(w.remote, "for-each-ref", "--format=%(taggername) %(contents:subject)", "refs/tags/release-2")).toBe("Mates Release 2");
  const tagObject = w.remoteHead("refs/tags/release-2");

  w.commit("app.ts", "more\n");
  expect((await pushToGithub("app3", w.deps({ tags }))).ok).toBe(true);
  expect(w.remoteHead("refs/tags/release-2")).toBe(tagObject);

  // A tag moved on GitHub is reported as an error, not moved back.
  git(w.remote, "tag", "-f", "release-1", two);
  const moved = await pushToGithub("app3", w.deps({ tags }));
  expect(moved.ok).toBe(false);
  expect(moved.diverged).toBeUndefined();
  expect(moved.error).toContain("release tags");
  expect(w.remoteHead("refs/tags/release-1")).toBe(two);
});

test("a failed push is recorded as a sentence without the token", async () => {
  const w = world();
  w.commit("README.md", "hello\n");
  const outcome = await pushToGithub("app4", w.deps({ remoteUrl: `${w.remote}-missing/${TOKEN}` }));
  expect(outcome.ok).toBe(false);
  expect(outcome.error).toStartWith("The push to GitHub failed:");
  expect(outcome.error).not.toContain(TOKEN);
  expect(JSON.stringify(w.recorded)).not.toContain(TOKEN);
  expect(readdirSync(w.tmp)).toEqual([]);

  expect(scrub(`fatal: could not read from ${TOKEN}`, TOKEN)).toBe("fatal: could not read from [redacted]");
});

test("a skip stops quietly, without recording anything", async () => {
  const w = world();
  const deps = { ...w.deps(), ticket: async () => ({ skip: "stopped" }) };
  expect(await pushToGithub("app5", deps)).toEqual({ skip: "stopped" });
  expect(w.recorded).toEqual([]);
});

test("pushes for one app run one at a time, and a burst during one makes exactly one more", async () => {
  const w = world();
  w.commit("README.md", "hello\n");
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
