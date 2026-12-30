import type { Machine } from "./providers";
import { PROJECT_DIR, changedFiles, git } from "./project";

// A sandbox is one working copy of its app among others: the app may have
// been saved from a Mac since (convex microApps/localWork.ts), while the
// sandbox slept or even while it worked. These bring the newest saved
// version into it without losing anything it holds: what was not committed
// is committed first, both sides are merged, and what git cannot merge is
// left with its marks for the builder to solve.

/** Both versions changed these files; the marks stand in them. */
export class VersionConflict extends Error {
  constructor(readonly files: string[]) {
    super(
      `The app was also changed somewhere else, on a Mac or by a restore, and that version is newer than the one you worked from. Both were merged, except in: ${files.join(", ")}. ` +
        `Each of these files holds both versions between <<<<<<< and >>>>>>> marks. Read them, keep what both sides were made for, take the marks out, run check, and commit. Nothing is saved until you do.`,
    );
  }
}

// Left while a commit is not saved to Casuro yet, so the next save sends it
// even when nothing changed since.
const UNSAVED = "/home/user/.casuro/unsaved";

export const markUnsaved = async (sandbox: Machine): Promise<void> => void (await sandbox.files.write(UNSAVED, ""));
export const markSaved = async (sandbox: Machine): Promise<void> => sandbox.files.remove(UNSAVED).catch(() => undefined);
export const hasUnsaved = (sandbox: Machine): Promise<boolean> => sandbox.files.exists(UNSAVED).catch(() => false);

/** Whether the sandbox's history holds this commit. */
export async function holds(sandbox: Machine, commit: string): Promise<boolean> {
  return (await git(sandbox, `merge-base --is-ancestor ${commit} HEAD`)).exitCode === 0;
}

const split = (text: string) => text.split("\0").filter(Boolean);

/** Whether a merge is under way, waiting to be committed. */
export async function merging(sandbox: Machine): Promise<boolean> {
  return /^[0-9a-f]{40}/.test((await git(sandbox, "rev-parse -q --verify MERGE_HEAD")).stdout);
}

/** Of a merge under way, the files whose marks still stand. */
export async function conflicts(sandbox: Machine): Promise<string[]> {
  const unmerged = split((await git(sandbox, "diff --name-only --diff-filter=U -z")).stdout);
  if (unmerged.length === 0) return [];
  const marked = split((await git(sandbox, `grep -l -z -E "^(<<<<<<<|>>>>>>>) " -- .`)).stdout);
  return unmerged.filter((file) => marked.includes(file));
}

/**
 * Merges the saved version `head` into the sandbox's clean tree. Throws
 * VersionConflict with the marks in place, or an error with the tree as it
 * was.
 */
export async function mergeVersion(sandbox: Machine, bundleUrl: string, head: string): Promise<void> {
  const res = await fetch(bundleUrl);
  if (!res.ok) throw new Error(`The app's newest version could not be downloaded (${res.status})`);
  const path = `${PROJECT_DIR}/.casuro-newest.bundle`;
  await sandbox.files.write(path, new Blob([new Uint8Array(await res.arrayBuffer()) as BlobPart]));
  // Into FETCH_HEAD only, so no name of it stays in the history that is bundled.
  const fetched = await git(sandbox, `fetch -q --no-tags ${path} refs/heads/main`, 120_000);
  await sandbox.files.remove(path).catch(() => undefined);
  if (fetched.exitCode !== 0) throw new Error(`The app's newest version could not be read: ${fetched.stderr.slice(-500)}`);

  const related = (await git(sandbox, `merge-base HEAD ${head}`)).exitCode === 0;
  if (!related && (await git(sandbox, "rev-list --count HEAD")).stdout.trim() === "1") {
    // Only the bare starter was here, made before the app was first saved from a Mac.
    const reset = await git(sandbox, `reset -q --hard ${head}`);
    if (reset.exitCode !== 0) throw new Error(`The app's newest version could not be checked out: ${reset.stderr.slice(-500)}`);
    return;
  }
  const merged = await git(sandbox, `merge -q ${related ? "" : "--allow-unrelated-histories "}-m "Merge the newest saved version" ${head}`);
  if (merged.exitCode === 0) return;
  const left = split((await git(sandbox, "diff --name-only --diff-filter=U -z")).stdout);
  if (left.length > 0) {
    // One side deleted a file the other changed, or both added a picture: no
    // marks to solve. The sandbox's file stays where it has one, and git
    // keeps the other in the history.
    const marked = await conflicts(sandbox);
    if (marked.length > 0) throw new VersionConflict(marked);
    const add = await git(sandbox, "add -A");
    if (add.exitCode === 0 && (await git(sandbox, "commit -q --no-edit")).exitCode === 0) return;
  }
  await git(sandbox, "merge --abort");
  throw new Error(`The app's newest version could not be merged: ${(merged.stderr || merged.stdout).slice(-500)}`);
}

/**
 * Brings the sandbox to the newest saved version when it does not hold it:
 * as a turn starts, or (quiet) as its preview is opened with no turn under
 * way, which then leaves alone whatever is not a clean merge. Answers with
 * the files that changed, or null when there was nothing to take.
 */
export async function takeNewest(
  sandbox: Machine,
  head: string | null | undefined,
  newestBundle: () => Promise<string | null>,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<string[] | null> {
  // A merge from before that is still to be solved comes first.
  if (await merging(sandbox)) {
    const left = await conflicts(sandbox);
    if (left.length > 0 && !quiet) throw new VersionConflict(left);
    return null;
  }
  if (!head || (await holds(sandbox, head))) return null;
  if ((await changedFiles(sandbox)).length > 0) {
    if (quiet) return null;
    // Left by a turn that was cut off. In the history now, so a merge cannot cost it.
    await git(sandbox, "add -A");
    const kept = await git(sandbox, 'commit -q -m "Work from a turn that was cut off"');
    if (kept.exitCode !== 0) throw new Error(`Unsaved work could not be committed: ${kept.stderr.slice(-500)}`);
    await markUnsaved(sandbox);
  }
  const url = await newestBundle();
  if (!url) return null;
  const before = (await git(sandbox, "rev-parse HEAD")).stdout.trim();
  try {
    await mergeVersion(sandbox, url, head);
  } catch (error) {
    if (quiet && error instanceof VersionConflict) {
      await git(sandbox, "merge --abort");
      return null;
    }
    throw error;
  }
  return split((await git(sandbox, `diff --name-only -z ${before} HEAD`)).stdout);
}

/** Whether these changes need the packages installed and next dev started again. */
export const needsInstall = (files: string[]): boolean => files.some((f) => f === "package.json" || f === "bun.lock");
export const needsRestart = (files: string[]): boolean => needsInstall(files) || files.some((f) => /^next\.config\./.test(f));
