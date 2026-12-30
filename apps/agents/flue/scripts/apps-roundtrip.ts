// The Apps platform's round trip:
// a repository to a live address and back to nothing, leaving nothing
// behind. Against the real Fly.io, Neon and Tigris of the deployment the
// web app's Convex points at.
//
//   cd apps/agents/flue && bun run scripts/apps-roundtrip.ts [--keep]
//
// 1. Creates an app ("Round trip <time>") in a workspace that has Apps,
//    as the person who made the first app there, and waits for its machine,
//    database and buckets.
// 2. Saves the starter as its first version, as the builder would (a git
//    bundle in the platform's bucket, and the commit recorded).
// 3. Publishes it and waits until it is live, then opens its address through
//    the gateway, and checks the machine's own address refuses a stranger.
//    It then restores the live database to a moment between two writes,
//    as a failed release would, and checks only the first write is there.
// 4. Deletes it and waits for the teardown, then asks each vendor whether
//    anything of it is left, and checks the address no longer answers.
//
// Prints each step's time and exits 1 on any failure. --keep stops after
// step 3 and leaves the app, to look at by hand.
//
// Needs, in apps/agents/flue/.env: the server secret and Convex URL the
// builder uses; and `npx convex` logged in for apps/web (it calls the
// internal functions in apps/web/convex/microApps/roundtrip.ts).
import "../src/env";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../src/glue";

const HERE = dirname(fileURLToPath(import.meta.url));
const STARTER = resolve(HERE, "../template-app");
const WEB = resolve(HERE, "../../../web");
const KEEP = process.argv.includes("--keep");
const GATE_SECONDS = 5 * 60;

function appsDomain(): string {
  const fromEnv = process.env.APPS_DOMAIN ?? process.env.NEXT_PUBLIC_APPS_DOMAIN;
  if (fromEnv) return fromEnv;
  try {
    const line = readFileSync(join(WEB, ".env.local"), "utf8").match(/^NEXT_PUBLIC_APPS_DOMAIN=(.*)$/m);
    if (line) return line[1].trim().replace(/^"|"$/g, "");
  } catch {
    // No .env.local: the default below.
  }
  return "apps.example.com";
}

/** One of roundtrip.ts's internal functions, through the Convex CLI. */
function internal<T>(fn: string, args: Record<string, unknown> = {}): T {
  const out = spawnSync("npx", ["convex", "run", `microApps/roundtrip:${fn}`, JSON.stringify(args)], {
    cwd: WEB,
    encoding: "utf8",
  });
  if (out.status !== 0) throw new Error(`convex run ${fn} failed: ${(out.stderr || out.stdout).trim().split("\n").slice(-3).join(" | ")}`);
  const text = out.stdout.trim();
  return (text ? JSON.parse(text) : null) as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, check: () => T | null | Promise<T | null>, limitSeconds: number): Promise<T> {
  const until = Date.now() + limitSeconds * 1000;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > until) throw new Error(`${what}: not done after ${limitSeconds} s`);
    await sleep(3000);
  }
}

function git(cwd: string, ...args: string[]): string {
  const out = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args[0]} failed: ${out.stderr.trim()}`);
  return out.stdout.trim();
}

type State = {
  status: string;
  slug: string;
  sessionId: string | null;
  provisioned: boolean;
  provisionError: string | null;
  teardownError: string | null;
  flyApp: string | null;
  projectId: string | null;
  repoKey: string | null;
  release: { status: string; error: string | null } | null;
  secretsLeft: boolean;
};

const started = Date.now();
const seconds = (since: number) => `${Math.round((Date.now() - since) / 1000)} s`;
const step = (line: string) => console.log(`[${seconds(started).padStart(5)}] ${line}`);

async function main() {
  const domain = appsDomain();
  const who = internal<{ organizationId: string; userId: string } | null>("defaults");
  if (!who) throw new Error("No app exists yet to take a workspace and a person from; create one in Mates first.");

  // 1. The app.
  const name = `Round trip ${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`;
  const { appId, sessionId } = internal<{ appId: string; sessionId: string }>("create", { ...who, name });
  step(`created ${name} (${appId})`);
  let state = await waitFor(
    "setup",
    () => {
      const s = internal<State>("state", { appId });
      if (s.provisionError) throw new Error(`setup failed: ${s.provisionError}`);
      return s.provisioned ? s : null;
    },
    180,
  );
  step(`set up: Fly app ${state.flyApp}, Neon project ${state.projectId}`);

  // 2. Its first version: the starter, committed and bundled.
  const work = mkdtempSync(join(tmpdir(), "casuro-roundtrip-"));
  try {
    const files = git(STARTER, "ls-files", "-z").split("\0").filter(Boolean);
    for (const file of files) {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      cpSync(join(STARTER, file), join(work, file));
    }
    git(work, "init", "-q", "-b", "main");
    git(work, "add", "-A");
    git(work, "-c", "user.name=Casuro", "-c", "user.email=builder@example.invalid", "commit", "-q", "-m", "Round trip");
    const sha = git(work, "rev-parse", "HEAD");
    git(work, "bundle", "create", "-q", "repo.bundle", "--all");
    const bundle = readFileSync(join(work, "repo.bundle"));
    const convex = convexClient();
    const { putUrl } = (await convex.action(anyApi.microApps.builder.repoUrls, { secret: glueSecret(), sessionId })) as {
      putUrl: string;
    };
    const put = await fetch(putUrl, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: bundle });
    if (!put.ok) throw new Error(`uploading the repository failed: HTTP ${put.status}`);
    await convex.mutation(anyApi.microApps.builder.recordTurn, {
      secret: glueSecret(),
      sessionId,
      sha,
      message: "Round trip",
      files,
    });
    step(`saved the starter as ${sha.slice(0, 7)} (${files.length} files)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  // 3. Published, and open at its address.
  const publishing = Date.now();
  internal("publish", { appId });
  state = await waitFor(
    "publishing",
    () => {
      const s = internal<State>("state", { appId });
      if (s.release?.status === "failed") throw new Error(`publishing failed: ${s.release.error}`);
      return s.release?.status === "live" ? s : null;
    },
    600,
  );
  step(`live in ${seconds(publishing)}`);
  const address = `https://${state.slug}.${domain}`;
  const health = await fetch(`${address}/_casuro/health`);
  if (health.status !== 200) throw new Error(`${address} answered ${health.status}`);
  step(`${address} answers through the gateway`);
  const direct = await fetch(`https://${state.flyApp}.fly.dev/`, { redirect: "manual" });
  if (direct.status !== 403) throw new Error(`the machine's own address answered ${direct.status} to a stranger, not 403`);
  step(`its machine refuses a request that did not come through the gateway (403)`);
  const live = seconds(started);

  // 3b. A restore from backup, for real, on its live database.
  const restore = internal<{ kept: boolean; undone: boolean; restoreMs: number }>("restoreCheck", { appId });
  if (!restore.kept || !restore.undone) {
    throw new Error(`the restore did not take the database back: ${restore.kept ? "" : "the record before it was lost; "}${restore.undone ? "" : "the record after it is still there"}`);
  }
  step(`restored its live database to a moment before a write, in ${Math.round(restore.restoreMs / 1000)} s: the earlier record kept, the later one gone`);

  if (KEEP) {
    step(`kept: ${address} (app ${appId}); delete it in Mates when done`);
    return;
  }

  // 4. Gone, and nothing left behind.
  const removing = Date.now();
  internal("remove", { appId });
  await waitFor(
    "teardown",
    () => {
      const s = internal<State>("state", { appId });
      if (s.teardownError) throw new Error(`teardown failed: ${s.teardownError}`);
      return s.status === "deleted" && !s.secretsLeft ? s : null;
    },
    180,
  );
  step(`deleted in ${seconds(removing)}`);
  const left = internal<string[]>("leftovers", {
    appId,
    flyApp: state.flyApp,
    projectId: state.projectId,
    ...(state.repoKey ? { repoKey: state.repoKey } : {}),
  });
  if (left.length) throw new Error(`left behind: ${left.join("; ")}`);
  step(`nothing left at Fly.io, Neon or Tigris`);
  // The gateway keeps an app's route for 30 s (apps/web/micro-apps/gateway ROUTE_TTL_MS), so
  // the address may answer for that long after the app is gone.
  await waitFor(
    "the address to stop answering",
    async () => ((await fetch(`${address}/_casuro/health`)).status === 404 ? true : null),
    60,
  );
  step(`${address} no longer answers (404)`);

  const total = (Date.now() - started) / 1000;
  console.log(`\nLive in ${live}; created, published and gone in ${Math.round(total)} s (gate: ${GATE_SECONDS} s).`);
  if (total > GATE_SECONDS) {
    console.log("Over the gate.");
    process.exit(1);
  }
}

main().catch((error) => {
  step(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
