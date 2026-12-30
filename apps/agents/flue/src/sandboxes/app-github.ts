import { BUILDER_EMAIL, PRODUCT_NAME, PRODUCT_NAMES } from "../instance";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import { hostGit as git, type GitResult } from "./host-git";

// The mirror of an app's repository to its owner's GitHub
// (POST /jobs/micro-app-github-push).
// Casuro's bundle in the bucket stays the source of truth: each push clones
// the latest bundle and pushes its main to the GitHub branch, never with
// force, so a change someone made on GitHub stops the mirror instead of
// being overwritten.
//
// It runs here on the Flue host, not in a sandbox: the builder's sandbox
// may be asleep, and the model working there must never be able to read a
// GitHub token. The token reaches git only through GIT_ASKPASS, from the
// environment of the one push command: never in a URL, an argument, a
// file's contents or a log line.

export interface PushTicket {
  bundleUrl: string;
  remoteUrl: string;
  token: string;
  branch: string;
  /** The app's releases, to be made as tags here (they never reach the bundle). */
  tags: { name: string; commit: string; message: string }[];
}

export type PushOutcome =
  | { ok: true; commit: string }
  | { ok: false; diverged: true }
  | { ok: false; error: string };

export interface GithubPushDeps {
  ticket(appId: string): Promise<PushTicket | { skip: string }>;
  record(appId: string, outcome: PushOutcome): Promise<void>;
  download(url: string): Promise<Uint8Array>;
  log(line: string): void;
  /** Where the temporary directories go; the system's by default. */
  tmpRoot?: string;
}

const CLONE_TIMEOUT_MS = 120_000;
const PUSH_TIMEOUT_MS = 180_000;
const LOCAL_TIMEOUT_MS = 30_000;

// The askpass script holds no secret: it hands git the token from the
// environment it is run with. GitHub takes an installation token as the
// password of the user x-access-token.
const ASKPASS = `#!/bin/sh
case "$1" in
  Username*) printf '%s\\n' x-access-token ;;
  *) printf '%s\\n' "$CASURO_GITHUB_TOKEN" ;;
esac
`;

/** The token taken out of a text: it is the only secret that reaches git. */
export function scrub(text: string, token: string): string {
  return token ? text.split(token).join("[redacted]") : text;
}

/** What git said went wrong, in one sentence. */
function gitError(what: string, result: GitResult, token: string): string {
  const lines = scrub(`${result.stderr}\n${result.stdout}`, token)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("To ") && line !== "Done");
  const said = lines.filter((line) => /^(fatal|error|remote|!)/i.test(line)).pop() ?? lines.pop() ?? `exit ${result.code}`;
  return `${what} failed: ${said.replace(/^(fatal|error):\s*/i, "").slice(0, 300)}`;
}

// git push --porcelain marks a refused ref with "!"; "fetch first" (the
// remote has a commit we do not) and "non-fast-forward" both mean someone
// else pushed to the branch.
function rejectedAsDiverged(result: GitResult): boolean {
  return result.stdout
    .split("\n")
    .some((line) => line.startsWith("!") && /\((?:non-fast-forward|fetch first)\)/.test(line));
}

/** One push of an app's latest bundle to GitHub. Every outcome is recorded. */
export async function pushToGithub(appId: string, deps: GithubPushDeps): Promise<PushOutcome | { skip: string }> {
  const ticket = await deps.ticket(appId);
  if ("skip" in ticket) return ticket;
  const { token } = ticket;

  let outcome: PushOutcome;
  const dir = await mkdtemp(join(deps.tmpRoot ?? tmpdir(), "casuro-github-"));
  try {
    outcome = await pushTicket(ticket, dir);
  } catch (error) {
    outcome = { ok: false, error: scrub(`The push to GitHub failed: ${error instanceof Error ? error.message : String(error)}`, token) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  deps.log(
    `[apps] github push ${appId}: ${outcome.ok ? `pushed ${outcome.commit.slice(0, 7)}` : "diverged" in outcome ? "diverged, mirror stopped" : outcome.error}`,
  );
  await deps.record(appId, outcome);
  return outcome;

  async function pushTicket(t: PushTicket, workDir: string): Promise<PushOutcome> {
    if (!/^[A-Za-z0-9._/-]+$/.test(t.branch) || t.branch.startsWith("-")) return { ok: false, error: "The GitHub branch's name is not valid." };
    const bundlePath = join(workDir, "repo.bundle");
    const repo = join(workDir, "repo.git");
    const askpass = join(workDir, "askpass.sh");

    await writeFile(bundlePath, await deps.download(t.bundleUrl));
    const cloned = await git(["clone", "-q", "--mirror", "--", bundlePath, repo], { timeoutMs: CLONE_TIMEOUT_MS });
    if (cloned.code !== 0) return { ok: false, error: gitError(`Reading ${PRODUCT_NAMES} copy of the code`, cloned, token) };
    const head = await git(["rev-parse", "--verify", "refs/heads/main^{commit}"], { cwd: repo, timeoutMs: LOCAL_TIMEOUT_MS });
    if (head.code !== 0) return { ok: false, error: `${PRODUCT_NAMES} copy of the code has no main branch to push.` };
    const commit = head.stdout.trim();

    await writeFile(askpass, ASKPASS);
    await chmod(askpass, 0o700);
    const env = { GIT_ASKPASS: askpass, CASURO_GITHUB_TOKEN: t.token };

    const pushed = await git(["push", "--porcelain", "--", t.remoteUrl, `refs/heads/main:refs/heads/${t.branch}`], {
      cwd: repo,
      env,
      timeoutMs: PUSH_TIMEOUT_MS,
    });
    if (pushed.code !== 0) {
      if (rejectedAsDiverged(pushed)) return { ok: false, diverged: true };
      return { ok: false, error: gitError("The push to GitHub", pushed, token) };
    }

    if (t.tags.length) {
      const made = await makeTags(repo, t.tags);
      if (made) return { ok: false, error: made };
      // Never forced: a tag already on GitHub pointing elsewhere is
      // reported, not moved.
      const tagged = await git(["push", "--porcelain", "--", t.remoteUrl, "refs/tags/release-*:refs/tags/release-*"], {
        cwd: repo,
        env,
        timeoutMs: PUSH_TIMEOUT_MS,
      });
      if (tagged.code !== 0) return { ok: false, error: gitError("Pushing the release tags to GitHub", tagged, token) };
    }
    return { ok: true, commit };
  }
}

// A release's tag is made in the release job's throwaway sandbox and never
// reaches the bundle, so each push
// makes the tags again, as the release job does: annotated, by "Casuro",
// "Release N". Their date is the commit's, so every push makes the very
// same tag object and GitHub takes it as already there rather than as a
// moved tag. That is why the name stays "Casuro": tags made before the
// product was called Mates are on GitHub. The error, in a sentence, or null.
async function makeTags(repo: string, tags: PushTicket["tags"]): Promise<string | null> {
  for (const tag of tags) {
    if (!/^release-\d+$/.test(tag.name) || !/^[0-9a-f]{40}$/.test(tag.commit)) return `The release tag ${JSON.stringify(tag.name)} is not valid.`;
    const date = await git(["show", "-s", "--format=%cI", `${tag.commit}^{commit}`], { cwd: repo, timeoutMs: LOCAL_TIMEOUT_MS });
    if (date.code !== 0) return `The commit of ${tag.name} is not in ${PRODUCT_NAMES} copy of the code.`;
    const made = await git(
      ["-c", `user.name=${PRODUCT_NAME}`, "-c", `user.email=${BUILDER_EMAIL}`, "tag", "-f", "-a", tag.name, "-m", tag.message.slice(0, 200), tag.commit],
      { cwd: repo, env: { GIT_COMMITTER_DATE: date.stdout.trim() }, timeoutMs: LOCAL_TIMEOUT_MS },
    );
    if (made.code !== 0) return gitError(`Making the tag ${tag.name}`, made, "");
  }
  return null;
}

// ---------------------------------------------------------------------------
// One at a time per app; a request during a push makes exactly one more
// push after it, however many arrive, and that one reads the latest bundle.

const pushes = new Map<string, { again: boolean }>();

/** Start a push in the background, or mark one more after the one running. */
export function startGithubPush(appId: string, deps: GithubPushDeps = githubPushDeps()): Promise<void> {
  const running = pushes.get(appId);
  if (running) {
    running.again = true;
    return Promise.resolve();
  }
  const state = { again: false };
  pushes.set(appId, state);
  return (async () => {
    try {
      do {
        state.again = false;
        try {
          await pushToGithub(appId, deps);
        } catch (error) {
          // The ticket or the record could not be reached; the next
          // request (the next commit, or Try again) starts over.
          deps.log(`[apps] github push ${appId} not done: ${error instanceof Error ? error.message : String(error)}`);
        }
      } while (state.again);
    } finally {
      pushes.delete(appId);
    }
  })();
}

export function githubPushDeps(): GithubPushDeps {
  return {
    async ticket(appId) {
      return (await convexClient().action(anyApi.microApps.github.pushTicket, { secret: glueSecret(), appId })) as
        | PushTicket
        | { skip: string };
    },
    async record(appId, outcome) {
      await convexClient().mutation(anyApi.microApps.github.recordPush, {
        secret: glueSecret(),
        appId,
        ...(outcome.ok ? { ok: true, commit: outcome.commit } : "diverged" in outcome ? { ok: false, diverged: true } : { ok: false, error: outcome.error }),
      });
    },
    async download(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${PRODUCT_NAMES} copy of the code could not be read (HTTP ${res.status}).`);
      return new Uint8Array(await res.arrayBuffer());
    },
    log: (line) => console.log(line),
  };
}
