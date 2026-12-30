import { BUILDER_EMAIL, PRODUCT_NAME } from "../instance";
import type { Machine } from "./providers";

// The project folder inside a builder sandbox, and the git helpers that keep
// its history (sandboxes/app-project.ts builds an app there).

export const PROJECT_DIR = "/home/user/app";

// ---------------------------------------------------------------------------
// Git: the workspace is a repository. Every publish is a commit, and the
// whole history travels as a git bundle in Casuro's storage, so a fresh
// sandbox clones the real history instead of starting from the starter.

// Git's own tidying ends before the command does: left to itself it goes on in the background,
// and can take a folder away under the next command ("unable to create temporary file").
export const GIT_IDENTITY = `-c user.name="${PRODUCT_NAME} builder" -c user.email="${BUILDER_EMAIL}" -c gc.autoDetach=false -c maintenance.autoDetach=false`;

export async function git(sandbox: Machine, args: string, timeoutMs = 60_000) {
  const result = await sandbox.commands
    .run(`git ${GIT_IDENTITY} ${args}`, { cwd: PROJECT_DIR, timeoutMs })
    .catch((error: unknown) => {
      const e = error as { exitCode?: number; stdout?: string; stderr?: string; message?: string };
      return { exitCode: e.exitCode ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? e.message ?? String(error) };
    });
  return result;
}

/** Make the workspace a repository with the current tree committed. */
export async function ensureRepo(sandbox: Machine): Promise<void> {
  if (await sandbox.files.exists(`${PROJECT_DIR}/.git/HEAD`)) return;
  await git(sandbox, "init -q -b main");
  await git(sandbox, "add -A");
  await git(sandbox, 'commit -q -m "Starter" --allow-empty');
}

/** Files changed since the last commit, for an auto-publish message. */
export async function changedFiles(sandbox: Machine): Promise<string[]> {
  await ensureRepo(sandbox);
  const status = await git(sandbox, "status --porcelain");
  return status.stdout
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
}

/** The whole history as a git bundle (bytes). */
export async function bundleRepo(sandbox: Machine): Promise<Uint8Array> {
  const path = `${PROJECT_DIR}/.casuro-repo.bundle`;
  const created = await git(sandbox, `bundle create ${path} --all`);
  if (created.exitCode !== 0) throw new Error(`git bundle failed: ${created.stderr.slice(-500)}`);
  const data = await sandbox.files.read(path, { format: "bytes" });
  await sandbox.files.remove(path).catch(() => undefined);
  return data;
}

/**
 * Replace the working tree with a bundle's history, checked out at `commit`
 * (or its main). The caller installs its packages (installDeps).
 */
export async function restoreFromBundle(sandbox: Machine, bundle: Uint8Array, commit?: string | null): Promise<void> {
  // Inside the project: /tmp is not always writable through the files API.
  const path = `${PROJECT_DIR}/.casuro-restore.bundle`;
  await sandbox.files.write(path, new Blob([bundle as BlobPart]));
  await git(sandbox, "init -q -b main");
  // Into a remote namespace: git refuses to fetch straight into the
  // checked-out branch. main is then reset to the wanted commit, so the next
  // commit continues history from there.
  const fetched = await git(
    sandbox,
    `fetch -q ${path} "+refs/heads/*:refs/remotes/bundle/*" "+refs/tags/*:refs/tags/*"`,
    120_000
  );
  await sandbox.files.remove(path).catch(() => undefined);
  if (fetched.exitCode !== 0) throw new Error(`git fetch from bundle failed: ${fetched.stderr.slice(-500)}`);
  await git(sandbox, "checkout -q -B main");
  const reset = await git(sandbox, `reset -q --hard ${commit ?? "bundle/main"}`);
  if (reset.exitCode !== 0) throw new Error(`git reset failed: ${reset.stderr.slice(-500)}`);
  await git(sandbox, "clean -q -fd -e node_modules -e dist");
}

const FROZEN_INSTALL = "bun install --frozen-lockfile";

/**
 * Install the project's packages with Bun. The starter's lockfile is ours,
 * so it is followed exactly; an app's is followed when it has one that still
 * matches its package.json, and written otherwise. Returns the installer's
 * error when it failed, null when it worked.
 */
export async function installDeps(sandbox: Machine, of: "starter" | "app"): Promise<string | null> {
  const command = of === "starter" ? FROZEN_INSTALL : `if [ -f bun.lock ]; then ${FROZEN_INSTALL} || bun install; else bun install; fi`;
  return await sandbox.commands.run(command, { cwd: PROJECT_DIR, timeoutMs: 300_000 }).then(
    () => null,
    (error: unknown) => {
      const e = error as { stderr?: string; message?: string };
      return e.stderr || e.message || String(error);
    },
  );
}
