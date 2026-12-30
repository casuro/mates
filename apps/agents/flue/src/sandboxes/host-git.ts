import { execFile } from "node:child_process";
import { tmpdir } from "node:os";

// Settings that keep the host's own git setup out of a job: no global or
// system config (signing, rewrites), no credential helper (a stored GitHub
// login would answer before the askpass), no hooks.
const ISOLATED = ["-c", "credential.helper=", "-c", "core.hooksPath=/dev/null"];

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** git on this host, for the jobs that work on an app's repository without a sandbox. Never throws. */
export function hostGit(args: string[], options: { cwd?: string; env?: Record<string, string>; timeoutMs: number; maxBuffer?: number }): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...ISOLATED, ...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: process.env.HOME ?? tmpdir(),
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          LANG: "C",
          LC_ALL: "C",
          ...options.env,
        },
      },
      (error, stdout, stderr) => {
        const e = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        const timedOut = Boolean(e?.killed);
        resolve({
          code: e ? (typeof e.code === "number" ? e.code : 1) : 0,
          stdout: String(stdout),
          stderr: timedOut ? `${String(stderr)}\ngit took too long and was stopped` : String(stderr),
        });
      },
    );
  });
}
