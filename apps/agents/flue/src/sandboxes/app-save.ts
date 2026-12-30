import { BUILDER_EMAIL, PRODUCT_NAME, PRODUCT_NAMES } from "../instance";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declaredJobsFrom, neededSecretsFrom, webhooksFrom } from "./app-project";
import { hostGit, type GitResult } from "./host-git";
import { FORBIDDEN_FILES, PLATFORM_FILE_VERSIONS, platformFilesProblem } from "./platform-files";

// A version of an app that was not made in its sandbox: one built on
// someone's Mac, or an earlier one restored (convex microApps/localWork.ts;
// POST /jobs/micro-app-save). A Mac's bundle is a stranger's file: git reads
// it here, in a folder of its own that is deleted after, and nothing of the
// app is checked out or run. What passes is written as a new bundle holding
// only main, made here, so the app's saved copy is what was checked, and
// neither a later upload to the same address nor a stray branch can change
// it.

export interface SaveJob {
  kind: "save" | "restore";
  /** save: the Mac's upload. restore: the app's own newest bundle. */
  bundleUrl: string;
  putUrl: string;
  /** The app's newest saved version; null when it has none. */
  parent: string | null;
  /** save: the version sent. restore: the earlier one to go back to. */
  commit: string;
  /** restore: the new commit's message. */
  message?: string;
}

export type SaveAnswer =
  | {
      ok: true;
      commit: string;
      files: string[];
      neededSecrets: ReturnType<typeof neededSecretsFrom>;
      jobs: ReturnType<typeof declaredJobsFrom>;
      webhooks: string[];
      readme: string | null;
    }
  | { refused: "missing" }
  | { refused: "check"; why: string };

export interface SaveDeps {
  /** The bytes at an address; null when nothing is there. Throws for trouble. */
  download(url: string, max: number): Promise<Uint8Array | null | "too large">;
  upload(url: string, bundle: Uint8Array): Promise<void>;
  tmpRoot?: string;
}

export const SAVE_LIMITS = {
  /** As a playbook's copy allows (convex microApps/playbooks.ts). */
  bundleBytes: 64 * 1024 * 1024,
  files: 5000,
  /** GitHub refuses a file over 100 MB; an app has no use for one near it. */
  fileBytes: 25 * 1024 * 1024,
  treeBytes: 200 * 1024 * 1024,
};

const GIT_TIMEOUT_MS = 120_000;
const SHA = /^[0-9a-f]{40}$/;
// As ALWAYS_EXCLUDED in app-project.ts: values and build output are never code.
const NEVER_SAVED = /(^|\/)(\.env(\.(?!example$)[^/]*)?|node_modules|\.next|\.clerk)(\/|$)/;

class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why);
};

/** Checks (or makes) the version, writes its bundle to putUrl, and says what it holds. Throws only for trouble that may pass. */
export async function saveVersion(job: SaveJob, deps: SaveDeps = saveDeps()): Promise<SaveAnswer> {
  if (!SHA.test(job.commit) || (job.parent !== null && !SHA.test(job.parent))) return { refused: "check", why: "A version is named by its full id." };
  const bundle = await deps.download(job.bundleUrl, SAVE_LIMITS.bundleBytes);
  if (bundle === "too large") return { refused: "check", why: "The app's code and its history are over 64 MB. Take large files out of it." };
  if (!bundle || bundle.byteLength === 0) {
    if (job.kind === "restore") throw new Error("The app's saved code could not be read");
    return { refused: "missing" };
  }
  const dir = await mkdtemp(join(deps.tmpRoot ?? tmpdir(), "casuro-save-"));
  try {
    const repo = await openBundle(bundle, dir);
    const commit = job.kind === "restore" ? await restored(repo, job) : await checked(repo, job);
    const files = await changed(repo, job.parent, commit);
    await must(repo, ["update-ref", "refs/heads/main", commit]);
    const out = join(dir, "kept.bundle");
    await must(repo, ["bundle", "create", "-q", out, "HEAD", "refs/heads/main"]);
    await deps.upload(job.putUrl, new Uint8Array(await readFile(out)));
    const manifest = await fileAt(repo, commit, "casuro.json");
    const readme = await fileAt(repo, commit, "README.md");
    return {
      ok: true,
      commit,
      files,
      neededSecrets: neededSecretsFrom(manifest),
      jobs: declaredJobsFrom(manifest),
      webhooks: webhooksFrom(manifest),
      readme: readme ? readme.slice(0, 20_000) : null,
    };
  } catch (error) {
    if (error instanceof Refusal) return { refused: "check", why: error.message };
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function git(repo: string, args: string[], env?: Record<string, string>): Promise<GitResult> {
  return hostGit(args, { cwd: repo, env, timeoutMs: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
}

async function must(repo: string, args: string[], env?: Record<string, string>): Promise<string> {
  const result = await git(repo, args, env);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim().slice(-300)}`);
  return result.stdout.trim();
}

/** The bundle's main in a bare repository of its own, every object checked and none missing. */
async function openBundle(bundle: Uint8Array, dir: string): Promise<string> {
  const path = join(dir, "sent.bundle");
  await writeFile(path, bundle);
  const repo = join(dir, "repo.git");
  await must(dir, ["init", "-q", "--bare", "-b", "main", repo]);
  // Objects stay packed, so a small file cannot unfold into many large ones on disk.
  const fetched = await git(repo, [
    "-c", "transfer.fsckObjects=true",
    "-c", "fetch.unpackLimit=1",
    "fetch", "-q", "--no-tags", "--no-recurse-submodules", path, "+refs/heads/main:refs/heads/main",
  ]);
  // A history that was cut (a shallow copy, or only its newest part) names
  // commits the file does not hold, and git does not take it.
  if (fetched.code !== 0) refuse("The app's history did not arrive whole. Send all of it, from its first version on.");
  if (await git(repo, ["rev-list", "--objects", "--quiet", "refs/heads/main"]).then((r) => r.code !== 0)) {
    refuse("The app's history did not arrive whole. Send all of it, from its first version on.");
  }
  return repo;
}

const lines = (text: string) => text.split("\n").filter(Boolean);

async function fileAt(repo: string, commit: string, path: string): Promise<string | null> {
  const shown = await git(repo, ["show", `${commit}:${path}`]);
  return shown.code === 0 ? shown.stdout : null;
}

/** A Mac's version, once it holds the app's own history and nothing that may not be in an app. */
async function checked(repo: string, job: SaveJob): Promise<string> {
  const main = await must(repo, ["rev-parse", "refs/heads/main^{commit}"]);
  if (main !== job.commit) refuse("The code that arrived is not the version it was sent as.");
  const roots = lines(await must(repo, ["rev-list", "--max-parents=0", main]));
  let known: string[] = [];
  if (job.parent) {
    if ((await git(repo, ["merge-base", "--is-ancestor", job.parent, main])).code !== 0) {
      refuse("This version does not hold the app's saved history, so saving it would lose what is there.");
    }
    known = lines(await must(repo, ["rev-list", "--max-parents=0", job.parent]));
  }
  // Every beginning is the app's own already, or a Casuro starter, of any
  // version there has been: its safety files say so.
  for (const root of roots) {
    if (!known.includes(root) && ((await platformProblem(repo, root)) || (await fileAt(repo, root, "casuro.json")) === null)) {
      refuse(`This history does not start from ${PRODUCT_NAMES} starter, so it is not this app's.`);
    }
  }
  await checkTree(repo, main);
  const problem = await platformProblem(repo, main);
  // What was already so in the saved version is for the builder to put
  // right, and stops the next release, not every save until then.
  if (problem && problem !== (job.parent ? await platformProblem(repo, job.parent) : null)) refuse(problem);
  return main;
}

async function checkTree(repo: string, commit: string): Promise<void> {
  const entries = (await must(repo, ["ls-tree", "-r", "-l", "-z", commit])).split("\0").filter(Boolean);
  if (entries.length > SAVE_LIMITS.files) refuse(`An app holds at most ${SAVE_LIMITS.files} files, and this one has ${entries.length}.`);
  let total = 0;
  for (const entry of entries) {
    const tab = entry.indexOf("\t");
    const path = entry.slice(tab + 1);
    const [, type, , size] = entry.slice(0, tab).split(/\s+/);
    if (type !== "blob") refuse(`${path} is another repository. An app holds its own files only.`);
    if (NEVER_SAVED.test(path)) refuse(`${path} may not be saved with the app's code.`);
    if (Number(size) > SAVE_LIMITS.fileBytes) refuse(`${path} is over 25 MB. Keep files that large out of the app's code.`);
    total += Number(size);
  }
  if (total > SAVE_LIMITS.treeBytes) refuse("The app's files are over 200 MB together. Take large files out of it.");
}

/** As the release job asks of a checkout (platformFilesCommand), of a commit. */
async function platformProblem(repo: string, commit: string): Promise<string | null> {
  const files = Object.keys(PLATFORM_FILE_VERSIONS);
  const listed = (await must(repo, ["ls-tree", "-r", "-z", commit, "--", ...files, ...FORBIDDEN_FILES])).split("\0").filter(Boolean);
  const blobs = new Map<string, string>();
  for (const entry of listed) {
    const tab = entry.indexOf("\t");
    blobs.set(entry.slice(tab + 1), entry.slice(0, tab).split(" ")[2]);
  }
  const report: string[] = [];
  for (const file of files) {
    const blob = blobs.get(file);
    report.push(`${blob ? createHash("sha256").update((await git(repo, ["cat-file", "blob", blob])).stdout).digest("hex") : "MISSING"}  ${file}`);
  }
  for (const file of FORBIDDEN_FILES) if ([...blobs.keys()].some((path) => path === file || path.startsWith(`${file}/`))) report.push(`EXTRA  ${file}`);
  return platformFilesProblem(report.join("\n"), "save");
}

async function changed(repo: string, parent: string | null, commit: string): Promise<string[]> {
  const listed = parent
    ? await must(repo, ["diff", "--name-only", "-z", parent, commit])
    : await must(repo, ["ls-tree", "-r", "--name-only", "-z", commit]);
  return listed.split("\0").filter(Boolean);
}

/**
 * The earlier version's files as a new commit on the newest. The database
 * migrations stay as they are now: the app's databases have run them, and
 * a migration that was run and is gone from drizzle/ stops every one after
 * it (template-app scripts/lib/migrations.mjs).
 */
async function restored(repo: string, job: SaveJob): Promise<string> {
  const { parent, commit } = job;
  if (!parent || (await git(repo, ["merge-base", "--is-ancestor", commit, parent])).code !== 0) return refuse("This app has no such version.");
  // An index of its own; the work tree is only named, as git rm asks for one.
  const env = { GIT_DIR: repo, GIT_WORK_TREE: repo, GIT_INDEX_FILE: join(repo, "restore-index") };
  await must(repo, ["read-tree", commit], env);
  if ((await git(repo, ["cat-file", "-e", `${parent}:drizzle`])).code === 0) {
    await must(repo, ["rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", "drizzle"], env);
    await must(repo, ["read-tree", "--prefix=drizzle/", `${parent}:drizzle`], env);
  }
  const tree = await must(repo, ["write-tree"], env);
  return await must(repo, [
    "-c", `user.name=${PRODUCT_NAME}`, "-c", `user.email=${BUILDER_EMAIL}`,
    "commit-tree", tree, "-p", parent, "-m", job.message || "Restored an earlier version",
  ]);
}

export function saveDeps(): SaveDeps {
  return {
    async download(url, max) {
      const res = await fetch(url);
      // Storage answers either for an object that is not there.
      if (res.status === 404 || res.status === 403) return null;
      if (!res.ok || !res.body) throw new Error(`The code could not be read (HTTP ${res.status})`);
      if (Number(res.headers.get("content-length") ?? 0) > max) return "too large";
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of res.body) {
        size += part.byteLength;
        if (size > max) return "too large";
        parts.push(part);
      }
      return Buffer.concat(parts);
    },
    async upload(url, bundle) {
      const res = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: new Blob([bundle as BlobPart]) });
      if (!res.ok) throw new Error(`The checked code could not be written (HTTP ${res.status})`);
    },
  };
}
