import { BUILDER_EMAIL, PRODUCT_NAME } from "../instance";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { rememberedId, splitId, type CreateMachine, type Machine } from "./providers";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import {
  libraryCommitMessage,
  libraryNote,
  libraryReportCommand,
  parseLibraryReport,
  planLibraryUpdate,
  readStarterLibrary,
  type StarterLibrary,
} from "./library-catchup";
import { VersionConflict, conflicts, hasUnsaved, holds, markSaved, markUnsaved, mergeVersion, merging, needsInstall, takeNewest } from "./app-version";
import { PROJECT_DIR, bundleRepo, changedFiles, installDeps, restoreFromBundle } from "./project";

// The project inside an app builder sandbox:
// a Next.js app from the starter in
// apps/agents/flue/template-app, a git repository from its first turn, run
// with `next dev` against the preview space, in the folder project.ts's git
// helpers work on. The repository bundle in the platform's bucket is the
// only durable copy of the work, pushed after every turn that changed files.

export const APP_DIR = PROJECT_DIR;
export const PREVIEW_PORT = 3000;
// Outside the project, so it is never committed and survives a git clean.
export const PREVIEW_LOG = "/home/user/next-dev.log";

// How long a paused sandbox is kept before its provider may delete it. After
// that the app is restored from its last commit, as it is for any fresh sandbox.
export const PAUSED_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * How an app builder sandbox is created. Its preview port answers only
 * requests that carry the sandbox's own headers, which the gateway sends
 * for the app's managers.
 *
 * When nobody has used it for its lifetime it is paused, not killed: its
 * files are kept, it costs no compute, and opening the app again resumes
 * it. Whether its programs are still running then is the provider's to
 * say, so the server is asked and started again when it does not answer.
 */
export function appSandboxOptions(ttlMs: number): CreateMachine {
  return { kind: "app", timeoutMs: ttlMs, pausedForMs: PAUSED_RETENTION_MS, labels: { purpose: "micro-app-builder" } };
}

/** One spelling of a remembered sandbox: the same one may be kept with its provider's name and without. */
export function fullSandboxId(sandboxId: string): string {
  const { provider, id } = splitId(sandboxId);
  return rememberedId(provider, id);
}

/** The steps of one opening and how long each took, for the log. */
export function stepTimer(now: () => number = () => Date.now()) {
  const start = now();
  let last = start;
  const steps: string[] = [];
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  return {
    done(step: string): void {
      const at = now();
      steps.push(`${step} ${seconds(at - last)}`);
      last = at;
    },
    summary: () => `${seconds(now() - start)} (${steps.join(", ")})`,
  };
}
export type StepTimer = ReturnType<typeof stepTimer>;

const STARTER_DIR = resolve(process.cwd(), "template-app");
// Never copied into a sandbox: installed or built output, and any local env
// file someone left in the starter folder.
const STARTER_SKIP = new Set(["node_modules", ".next", ".git", "next-env.d.ts", "tsconfig.tsbuildinfo"]);

function skipStarterEntry(name: string): boolean {
  return STARTER_SKIP.has(name) || (name.startsWith(".env") && name !== ".env.example");
}

function starterFiles(): { path: string; data: string }[] {
  if (!existsSync(STARTER_DIR)) throw new Error(`The app starter is missing at ${STARTER_DIR}`);
  const out: { path: string; data: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (skipStarterEntry(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push({ path: `${APP_DIR}/${relative(STARTER_DIR, full)}`, data: readFileSync(full, "utf8") });
    }
  };
  walk(STARTER_DIR);
  return out;
}

/** The starter's guide for the builder (template-app/AGENTS.md), or null when the starter has none. */
export function starterGuide(): string | null {
  try {
    return readFileSync(join(STARTER_DIR, "AGENTS.md"), "utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Commands

type RunResult = { exitCode: number; stdout: string; stderr: string };

async function run(
  sandbox: Machine,
  command: string,
  options: { cwd?: string; timeoutMs?: number; envs?: Record<string, string> } = {},
): Promise<RunResult> {
  return sandbox.commands
    .run(command, { cwd: options.cwd ?? APP_DIR, timeoutMs: options.timeoutMs ?? 60_000, envs: options.envs })
    .catch((error: unknown) => {
      // The provider rejects on a non-zero exit; the output is what the caller needs.
      const e = error as { exitCode?: number; stdout?: string; stderr?: string; message?: string };
      return { exitCode: e.exitCode ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? e.message ?? String(error) };
    });
}

const GIT_IDENTITY = `-c user.name="${PRODUCT_NAME} builder" -c user.email="${BUILDER_EMAIL}"`;

// Never committed, whatever the app's own .gitignore says: env files hold
// the preview's values, and the rest is installed or built output. Kept in
// .git/info/exclude, which is local to the sandbox and never travels.
// .clerk/ holds the claim token of an app's temporary Clerk keys
// (user-sign-in.ts): Casuro keeps that, never the app's code.
const ALWAYS_EXCLUDED = [".env", ".env.*", "!.env.example", "node_modules/", ".next/", "*.tsbuildinfo", ".casuro-*", ".clerk/"];

async function writeExcludes(sandbox: Machine): Promise<void> {
  await sandbox.files.write(`${APP_DIR}/.git/info/exclude`, `${ALWAYS_EXCLUDED.join("\n")}\n`);
}

/**
 * Make the project a repository whose first commit is the starter. Unlike
 * project.ts ensureRepo, the excludes are written between `git init` and the
 * first `git add`, so nothing above can reach the history even once.
 */
export async function initAppRepo(sandbox: Machine): Promise<void> {
  if (await sandbox.files.exists(`${APP_DIR}/.git/HEAD`)) {
    await writeExcludes(sandbox);
    return;
  }
  await run(sandbox, "git init -q -b main");
  await writeExcludes(sandbox);
  await run(sandbox, `git ${GIT_IDENTITY} add -A`);
  await run(sandbox, `git ${GIT_IDENTITY} commit -q -m "Starter" --allow-empty`);
}

/** Where a sandbox keeps the builder's design references: outside the app's project, so never committed with it. */
export const DESIGN_DIR = "/home/user/.casuro/design";
const DESIGN_SOURCE = resolve(process.cwd(), "design-references");

/** The design references as files for a sandbox (design-references/README.md): each folder's notes and its licence. */
export function designReferenceFiles(from: string = DESIGN_SOURCE): { path: string; data: string }[] {
  if (!existsSync(from)) return [];
  const out: { path: string; data: string }[] = [];
  for (const source of readdirSync(from)) {
    const dir = join(from, source);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (name.endsWith(".md")) out.push({ path: `${DESIGN_DIR}/${name}`, data: readFileSync(join(dir, name), "utf8") });
      else if (name === "LICENSE") out.push({ path: `${DESIGN_DIR}/LICENSE-${source}`, data: readFileSync(join(dir, name), "utf8") });
    }
  }
  return out;
}

/** Put the design references in a sandbox that does not have this host's set. Safe to call on every opening. */
export async function writeDesignReferences(sandbox: Machine): Promise<void> {
  const files = designReferenceFiles();
  if (files.length === 0) return;
  const mark = `${DESIGN_DIR}/.set`;
  const set = String(files.reduce((sum, f) => sum + f.data.length, files.length));
  if ((await sandbox.files.read(mark).catch(() => null)) === set) return;
  await sandbox.files.write([...files, { path: mark, data: set }]);
}

// ---------------------------------------------------------------------------
// The platform (apps/web/convex/microApps/builder.ts)

export interface AppForAgent {
  appId: string;
  sessionId: string;
  organizationId: string;
  name: string;
  slug: string;
  stage: "design" | "build" | "ready";
  dataModel: string | null;
  dataModelApprovedAt: number | null;
  headCommit: string | null;
  repoKey: string;
  // The registry's model for the site apps.builder (or casuro/auto),
  // and its thinking level when one is set.
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";

interface ModelSettings {
  model?: string | null;
  thinkingLevel?: ThinkingLevel | null;
}

/**
 * The model settings a turn runs with: forAgent's, which follow the
 * organization's registry as it is now, then the seed's, then the
 * fallbacks (no model means the builder's fallback model).
 */
export function builderModelSettings(
  view: ModelSettings | null | undefined,
  seed: ModelSettings | null | undefined,
): { model: string | undefined; thinkingLevel: ThinkingLevel } {
  return {
    model: view?.model || seed?.model || undefined,
    thinkingLevel: view?.thinkingLevel ?? seed?.thinkingLevel ?? "low",
  };
}

/**
 * Who a turn's commit credits: the person who sent the message, from
 * the seed, then the person the session is for, from forAgent.
 */
export function commitCoAuthor(
  view: { requester?: Person | null } | null | undefined,
  seed: { sender?: Person | null; requester?: Person | null } | null | undefined,
): Person | null {
  return seed?.sender ?? view?.requester ?? seed?.requester ?? null;
}

export async function appForAgent(sessionId: string): Promise<AppForAgent> {
  return (await convexClient().query(anyApi.microApps.builder.forAgent, {
    secret: glueSecret(),
    sessionId,
  })) as AppForAgent;
}

/**
 * Whether an error is the platform saying the app is gone (deleted, or its
 * account no longer has Apps), and not that it could not be asked: the
 * words of builder.ts sessionAndApp, which every platform call checks.
 */
export function isAppGone(error: unknown): boolean {
  const said = (error as { data?: unknown } | null)?.data;
  return said === "App not found" || said === "Session not found";
}

interface RepoUrls {
  getUrl: string | null;
  putUrl: string;
  /** The newest saved version, and the place its successor's bundle goes. */
  head?: string | null;
  bundle?: string;
}

async function repoUrls(sessionId: string): Promise<RepoUrls> {
  return (await convexClient().action(anyApi.microApps.builder.repoUrls, {
    secret: glueSecret(),
    sessionId,
    own: true,
  })) as RepoUrls;
}

/**
 * Brings the sandbox to the app's newest saved version when it does not hold
 * it (./app-version.ts), with that version's packages installed. `migrate`
 * once its values are written, when the answer names migrations.
 */
export async function takeNewestVersion(
  sandbox: Machine,
  sessionId: string,
  head: string | null | undefined,
  options: { quiet?: boolean } = {},
): Promise<string[] | null> {
  const files = await takeNewest(sandbox, head, async () => (await repoUrls(sessionId)).getUrl, options);
  if (files && needsInstall(files)) await installApp(sandbox, sessionId);
  return files;
}

/**
 * Apply the app's migrations to its preview database: a version made on a
 * Mac was only ever run against the database there. What went wrong, or
 * null. Applying them again does nothing.
 */
export async function migratePreview(sandbox: Machine): Promise<string | null> {
  if (!(await sandbox.files.exists(`${APP_DIR}/scripts/migrate.mjs`))) return null;
  const migrated = await run(sandbox, "node --env-file=.env.local scripts/migrate.mjs", { timeoutMs: 180_000 });
  return migrated.exitCode === 0 ? null : (migrated.stderr || migrated.stdout).slice(-1500);
}

/**
 * Bring a sandbox's workspace in line with the app, with its packages
 * installed once. A sandbox that already holds the app's history keeps it
 * (it is this session's, with whatever the turn under way left
 * uncommitted); a fresh one gets the history from the bundle, checked out at
 * the session's head, or the starter before the first save.
 */
export async function prepareWorkspace(
  sandbox: Machine,
  sessionId: string,
  headCommit: string | null,
  timer: StepTimer = stepTimer(),
): Promise<"kept" | "restored" | "starter"> {
  if (await hasHistory(sandbox)) {
    await writeExcludes(sandbox);
    if (!(await sandbox.files.exists(`${APP_DIR}/node_modules/.bin/next`))) await installApp(sandbox, sessionId);
    timer.done("workspace kept");
    return "kept";
  }
  const { getUrl } = await repoUrls(sessionId);
  if (getUrl) {
    const res = await fetch(getUrl);
    if (!res.ok) throw new Error(`The app's repository could not be downloaded (${res.status})`);
    await restoreFromBundle(sandbox, new Uint8Array(await res.arrayBuffer()), headCommit);
    await writeExcludes(sandbox);
    timer.done("restored");
    await installApp(sandbox, sessionId);
    timer.done("installed");
    return "restored";
  }
  if (!(await sandbox.files.exists(`${APP_DIR}/package.json`))) await sandbox.files.write(starterFiles());
  timer.done("starter copied");
  const failed = await installDeps(sandbox, "starter");
  if (failed) throw new Error(`The starter's packages did not install in the sandbox:\n${failed.slice(-2000)}`);
  await initAppRepo(sandbox);
  timer.done("installed");
  return "starter";
}

/** Install a saved app's packages. One whose packages do not install still opens, so it can be fixed. */
async function installApp(sandbox: Machine, sessionId: string): Promise<void> {
  const failed = await installDeps(sandbox, "app");
  if (failed) console.warn(`[apps] ${sessionId} packages did not install:`, failed.slice(-500));
}

/**
 * Whether the sandbox holds the app's history: only with a commit checked
 * out, so a restore that was cut short is done again and not taken for the
 * app (a paused sandbox would otherwise keep it for days).
 */
async function hasHistory(sandbox: Machine): Promise<boolean> {
  if (!(await sandbox.files.exists(`${APP_DIR}/.git/HEAD`))) return false;
  return (await run(sandbox, "git rev-parse -q --verify HEAD")).exitCode === 0;
}

// ---------------------------------------------------------------------------
// Casuro's library, brought up to the starter's (./library-catchup.ts)

let starterLibrary: StarterLibrary | null = null;
// Sandboxes whose app was already compared with the starter by this process.
const caughtUp = new Set<string>();
// What the builder is told at its next turn, kept in the sandbox (outside
// the project) so a restart of Flue does not lose it.
const LIBRARY_NOTE = "/home/user/.casuro/library-note";

/**
 * Bring the app's copy of Casuro's library up to the starter's, once per
 * sandbox: one command reports what the app holds, and only what is missing
 * or different is written, then committed on its own. Returns what was
 * written, or null when the app was up to date. Paths holding uncommitted
 * work are left for a later opening.
 */
export async function catchUpLibrary(
  sandbox: Machine,
  starter: StarterLibrary = (starterLibrary ??= readStarterLibrary(STARTER_DIR)),
): Promise<string[] | null> {
  if (caughtUp.has(sandbox.sandboxId)) return null;
  const report = await run(sandbox, libraryReportCommand(starter));
  if (report.exitCode !== 0) throw new Error(`The library could not be compared: ${report.stderr.slice(-500)}`);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const update = planLibraryUpdate(starter, parseLibraryReport(report.stdout), hash);
  if (update.writes.length > 0) {
    await sandbox.files.write(update.writes.map((w) => ({ path: `${APP_DIR}/${w.path}`, data: w.data })));
    // From a file, as commitTurn's; the paths are the starter's own.
    const messageFile = ".casuro-commit-message";
    await sandbox.files.write(`${APP_DIR}/${messageFile}`, libraryCommitMessage(update));
    const paths = update.writes.map((w) => `'${w.path}'`).join(" ");
    const committed = await run(sandbox, `git ${GIT_IDENTITY} add -- ${paths} && git ${GIT_IDENTITY} commit -q -F ${messageFile} -- ${paths}`);
    await sandbox.files.remove(`${APP_DIR}/${messageFile}`).catch(() => undefined);
    if (committed.exitCode !== 0) throw new Error(`The library update could not be committed: ${committed.stderr.slice(-500)}`);
    const sha = (await run(sandbox, "git rev-parse HEAD")).stdout.trim();
    // Added to a note not yet told, which an earlier opening left.
    const earlier = await sandbox.files.read(LIBRARY_NOTE).catch(() => "");
    await sandbox.files.write(LIBRARY_NOTE, [earlier.trim(), libraryNote(update, sha || null)].filter(Boolean).join("\n"));
  }
  if (update.skipped.length === 0) caughtUp.add(sandbox.sandboxId);
  return update.writes.length > 0 ? update.writes.map((w) => w.path) : null;
}

/** The note of a library update not yet told to the builder, removed as it is read. */
export async function takeLibraryNote(sandbox: Machine): Promise<string | null> {
  const note = await sandbox.files.read(LIBRARY_NOTE).catch(() => null);
  if (note === null) return null;
  await sandbox.files.remove(LIBRARY_NOTE).catch(() => undefined);
  return note.trim() || null;
}

/**
 * An app started from a playbook has the playbook's code and its own, empty
 * preview database: apply the playbook's migrations to it and run its
 * sample data (scripts/seed.mjs, when the playbook has one). Run once, after
 * .env.local is written; both scripts read the database's address from it.
 */
export async function seedFromPlaybook(sandbox: Machine): Promise<void> {
  const migrate = await run(sandbox, "node --env-file=.env.local scripts/migrate.mjs", { timeoutMs: 180_000 });
  if (migrate.exitCode !== 0) {
    throw new Error(`The playbook's migrations could not be applied:\n${(migrate.stderr || migrate.stdout).slice(-1500)}`);
  }
  if (!(await sandbox.files.exists(`${APP_DIR}/scripts/seed.mjs`))) return;
  const seed = await run(sandbox, "node --env-file=.env.local scripts/seed.mjs", { timeoutMs: 180_000 });
  if (seed.exitCode !== 0) {
    throw new Error(`The playbook's sample data could not be added:\n${(seed.stderr || seed.stdout).slice(-1500)}`);
  }
}

/** A command in the app's folder, for steps kept outside this file (user-sign-in.ts). */
export function runInApp(sandbox: Machine, command: string, options: { timeoutMs?: number } = {}): Promise<RunResult> {
  return run(sandbox, command, options);
}

/** Tell Casuro an app's users can now sign in: its temporary Clerk keys and their claim token. */
export async function reportUserSignIn(
  sessionId: string,
  keys: { publishableKey: string; secretKey: string; claimToken: string | null },
): Promise<void> {
  await convexClient().mutation(anyApi.microApps.builder.setUserSignIn, {
    secret: glueSecret(),
    sessionId,
    publishableKey: keys.publishableKey,
    secretKey: keys.secretKey,
    ...(keys.claimToken ? { claimToken: keys.claimToken } : {}),
  });
}

/** Tell Casuro the playbook's sample data is in, so it is not added again. */
export async function reportPlaybookSeeded(sessionId: string): Promise<void> {
  await convexClient().mutation(anyApi.microApps.playbooks.seeded, { secret: glueSecret(), sessionId });
}

// ---------------------------------------------------------------------------
// The preview: .env.local and next dev

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

function quoteEnvValue(value: string): string {
  // Next.js reads .env.local with dotenv and then expands $VAR, so a dollar
  // sign is escaped. dotenv has no escape for a quote, so the value is put in
  // whichever of its three quote kinds it does not contain.
  const body = value.replace(/\r?\n/g, "\\n").replace(/\$/g, "\\$");
  for (const q of ['"', "'", "`"]) {
    if (!body.includes(q)) return `${q}${body}${q}`;
  }
  throw new Error("A preview value contains every quote character and cannot be written to .env.local");
}

/**
 * The text of .env.local for the preview space's variables. Refuses anything
 * that is not the preview set: live values never reach a sandbox, and
 * CASURO_SPACE is the one variable that says which set this is.
 */
export function previewDotenv(env: Record<string, string>): string {
  if (env.CASURO_SPACE !== "preview") {
    throw new Error("Refusing to write .env.local: these are not the preview space's values");
  }
  const lines = [
    `# Written by ${PRODUCT_NAME} from the app's preview space. Do not edit or commit:`,
    "# it is rewritten at the start of every turn, and git ignores it.",
  ];
  for (const name of Object.keys(env).sort()) {
    if (!ENV_NAME.test(name)) throw new Error(`Invalid variable name in the preview space: ${name}`);
    lines.push(`${name}=${quoteEnvValue(env[name])}`);
  }
  return `${lines.join("\n")}\n`;
}

// Where the provider's network edge adds an owner's key (below), it answers
// for that host with its own certificate, which the sandbox's system store
// trusts and Node's own list does not. Node reads this only at start, so next dev is started
// with it rather than given it in .env.local.
//
// Clerk (an app's users' sign-in, user-sign-in.ts) has a keyless path that
// runs only under next dev and looks for its key under a NEXT_PUBLIC_
// name, which our apps never use (a release would bake it in empty): off
// here, so the preview behaves as the published app. Harmless without Clerk.
const PREVIEW_PROCESS_ENV = {
  NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/ca-certificates.crt",
  NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: "1",
};

/** The preview's variables and network rules, as the platform has them now. */
export interface PreviewSettings {
  dotenv: string;
  rules: PreviewNetworkRule[];
  /** The variables for a sandbox whose provider has no such rules: passes in place of the owner's keys (convex microApps/keyRelay.ts). */
  relayDotenv: string;
}

// A new app's database and buckets are made while its first sandbox is, and
// either can finish first, so the values are waited for.
const SETUP_WAIT_MS = 90_000;
const SETUP_POLL_MS = 1_000;
const stillSettingUp = (error: unknown) =>
  (error as { data?: unknown } | null)?.data === "This app is still being set up";

/** Runs `read` again until the app's own setup is done, or `waitMs` has passed; any other failure is thrown at once. */
export async function onceSetUp<T>(read: () => Promise<T>, waitMs = SETUP_WAIT_MS, pollMs = SETUP_POLL_MS): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await read();
    } catch (error) {
      if (!stillSettingUp(error) || Date.now() + pollMs > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}

export async function previewSettings(sessionId: string): Promise<PreviewSettings> {
  return await onceSetUp(() => readPreviewSettings(sessionId));
}

async function readPreviewSettings(sessionId: string): Promise<PreviewSettings> {
  const convex = convexClient();
  const [env, rules, passes] = (await Promise.all([
    convex.action(anyApi.microApps.builder.previewEnv, { secret: glueSecret(), sessionId }),
    convex.action(anyApi.microApps.builder.previewNetwork, { secret: glueSecret(), sessionId }),
    convex.action(anyApi.microApps.builder.previewKeyPasses, { secret: glueSecret(), sessionId }),
  ])) as [Record<string, string>, PreviewNetworkRule[], Record<string, string> | null];
  return { dotenv: previewDotenv(env), rules, relayDotenv: previewDotenv({ ...env, ...passes }) };
}

/**
 * Set the sandbox's network rules and write the preview space's variables
 * to .env.local. An owner's key is never among the variables, only a
 * placeholder; the rules put the value into requests to the one host the
 * app declared for it, at the provider's edge, outside the sandbox (convex
 * microApps/secrets.ts, "The preview never holds an owner's key"). Where the
 * provider has no such edge, the app gets a pass and Casuro adds the key. The
 * rules go first, so a value the owner took back stops being used at once.
 */
export async function writePreviewEnv(sandbox: Machine, sessionId: string, settings?: PreviewSettings): Promise<void> {
  const now = settings ?? (await previewSettings(sessionId));
  const { rules } = now;
  const dotenv = sandbox.setHeaderRules ? now.dotenv : now.relayDotenv;
  await applyNetworkRules(sandbox, rules);
  const path = `${APP_DIR}/.env.local`;
  const existing = await sandbox.files.read(path).catch(() => null);
  if (existing !== dotenv) await sandbox.files.write(path, dotenv);
}

export type PreviewNetworkRule = { host: string; headers: Record<string, string> };

// What each sandbox was last given, by a digest, so a page's beat every few
// minutes does not call the provider when nothing changed.
const appliedRules = new Map<string, string>();
// Per sandbox whose provider adds no headers: the hosts Casuro adds the key for.
const relayedHosts = new Map<string, string[]>();

export async function applyNetworkRules(sandbox: Machine, rules: PreviewNetworkRule[]): Promise<void> {
  const digest = createHash("sha256").update(JSON.stringify(rules)).digest("hex");
  if (appliedRules.get(sandbox.sandboxId) === digest) return;
  if (sandbox.setHeaderRules) await sandbox.setHeaderRules(rules);
  else relayedHosts.set(sandbox.sandboxId, rules.map((r) => r.host));
  appliedRules.set(sandbox.sandboxId, digest);
}

/** What the builder is told where only keyFetch can carry the owner's preview keys. */
export function keysNote(sandbox: Machine): string | null {
  const hosts = relayedHosts.get(sandbox.sandboxId) ?? [];
  if (hosts.length === 0) return null;
  return (
    `In this preview the owner's keys for ${hosts.join(", ")} go only with requests the app sends through keyFetch or keyFetcher. ` +
    "A library or a command that sends its own requests holds a stand-in and is refused by the service, so give it keyFetcher or call the API with keyFetch."
  );
}

/**
 * A sandbox that was just resumed: the rules are set again whatever they
 * were, before anything else is done with it, and values that changed while
 * it slept are replaced. They cannot be changed during a pause, so this is
 * the first moment they can be.
 */
export async function refreshResumed(sandbox: Machine, sessionId: string, settings: PreviewSettings): Promise<void> {
  appliedRules.delete(sandbox.sandboxId);
  await writePreviewEnv(sandbox, sessionId, settings);
}

// The certificates next dev was started with. A provider may put its edge's
// certificate in the bundle on every resume, and it can be another one when
// the sandbox comes back on another machine; Node reads the bundle only at
// start, so a server started with the old one is restarted.
const PREVIEW_CERTIFICATES = "/home/user/.casuro/preview-certificates";
const CERTIFICATES_DIGEST = `sha256sum ${PREVIEW_PROCESS_ENV.NODE_EXTRA_CA_CERTS}`;

/** Restart a resumed preview whose certificates changed while it slept. Returns whether it was. */
export async function restartOnNewCertificates(sandbox: Machine, sessionId: string): Promise<boolean> {
  const same = await run(sandbox, `${CERTIFICATES_DIGEST} | cmp -s - ${PREVIEW_CERTIFICATES}`, { cwd: "/home/user", timeoutMs: 15_000 });
  if (same.exitCode === 0) return false;
  await restartPreview(sandbox, sessionId);
  return true;
}

/** Whether next dev answers inside the sandbox (any status: compiling counts). */
export async function previewAnswers(sandbox: Machine): Promise<boolean> {
  const probe = await run(
    sandbox,
    `curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:${PREVIEW_PORT}/_casuro/health`,
    { timeoutMs: 15_000 },
  );
  return /^[2-5]\d\d$/.test(probe.stdout.trim());
}

/**
 * Make sure `next dev` is serving the project on port 3000, and tell the
 * platform where (the sandbox's address for that port) and with which
 * headers. The sandbox takes no public traffic:
 * only a request carrying those reaches it, and only the gateway
 * holds them. The health probe runs inside the sandbox, so it needs none.
 * Waits up to a minute for a first answer; a server that is still compiling
 * is fine.
 */
export async function ensurePreview(sandbox: Machine, sessionId: string): Promise<string> {
  if (!(await previewAnswers(sandbox))) {
    // In the background, so the call returns once it is started; the
    // process outlives it. Its output goes to a file the builder can read.
    await sandbox.commands.start(
      `mkdir -p /home/user/.casuro && ${CERTIFICATES_DIGEST} > ${PREVIEW_CERTIFICATES}; bunx next dev --port ${PREVIEW_PORT} --hostname 0.0.0.0 > ${PREVIEW_LOG} 2>&1`,
      { cwd: APP_DIR, envs: PREVIEW_PROCESS_ENV },
    ).catch((error: unknown) => console.warn("[apps] next dev did not start:", error instanceof Error ? error.message : error));
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !(await previewAnswers(sandbox))) {
      await new Promise((r) => setTimeout(r, 2_000));
    }
  }
  const { origin: previewUrl, headers } = await sandbox.expose(PREVIEW_PORT);
  await convexClient().mutation(anyApi.microApps.builder.setPreview, {
    secret: glueSecret(),
    sessionId,
    sandboxId: sandbox.sandboxId,
    previewUrl,
    ...(Object.keys(headers).length > 0 ? { trafficHeaders: headers } : {}),
  });
  return previewUrl;
}

/** Stop and start next dev, for a stuck server or after a dependency change. */
export async function restartPreview(sandbox: Machine, sessionId: string): Promise<string> {
  await run(sandbox, "pkill -f 'next dev' || true", { timeoutMs: 15_000 });
  await new Promise((r) => setTimeout(r, 1_000));
  return ensurePreview(sandbox, sessionId);
}

/** The starter's whole check (types, lint, env names, build). */
export async function checkApp(sandbox: Machine): Promise<{ ok: boolean; log: string }> {
  const result = await run(sandbox, "bun run check", { timeoutMs: 600_000 });
  return { ok: result.exitCode === 0, log: `${result.stdout}\n${result.stderr}`.trim() };
}

// ---------------------------------------------------------------------------
// Sub-agents the builder creates (create_agent)

/** A sub-agent the builder made for itself: a name for the task tool, a model, and its briefing. */
export interface BuilderAgent {
  name: string;
  model: string;
  /** The model's name, for the roster. */
  label: string;
  /** One line: what it is for, shown to the builder on the task tool. */
  description: string;
  /** Its standing instructions: who it is and how it works. */
  instructions: string;
  thinkingLevel?: ThinkingLevel;
}

/** As many sub-agents as a builder keeps: every one is listed on each request. */
export const MAX_BUILDER_AGENTS = 8;
const AGENT_NAME = /^[a-z][a-z0-9_]{1,30}$/;
/** Names the builder cannot give: the research helper's, and the task tool's own words. */
const TAKEN_AGENT_NAMES = new Set(["helper", "task", "builder"]);

/** Why this name cannot be a sub-agent's, or null when it can. */
export function agentNameProblem(name: string): string | null {
  if (!AGENT_NAME.test(name)) return "A name is 2 to 31 lowercase letters, digits and underscores, starting with a letter (\"reviewer\", \"seed_writer\").";
  if (TAKEN_AGENT_NAMES.has(name)) return `"${name}" is taken. Pick another name.`;
  return null;
}

/** The roster with this agent in it (replacing one of the same name), or null when it is full. */
export function withAgent(roster: BuilderAgent[], agent: BuilderAgent): BuilderAgent[] | null {
  const at = roster.findIndex((a) => a.name === agent.name);
  if (at >= 0) return roster.map((a, i) => (i === at ? agent : a));
  return roster.length >= MAX_BUILDER_AGENTS ? null : [...roster, agent];
}

// ---------------------------------------------------------------------------
// Pictures the builder makes (generate_image)

// Where a picture the builder makes is kept: in the app's own project, so
// it is committed with the turn and ships with the app.
export const PICTURES_DIR = "public/generated";
const PICTURE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** A file name from a picture's description: its first words, and a few random letters so two never collide. */
export function pictureFileName(prompt: string, mediaType: string, unique = crypto.randomUUID().slice(0, 6)): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 4)
    .join("-")
    .slice(0, 40);
  return `${words || "picture"}-${unique}.${PICTURE_EXTENSIONS[mediaType] ?? "png"}`;
}

// ---------------------------------------------------------------------------
// A turn's commit

export interface Person {
  name?: string | null;
  email?: string | null;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** `Co-Authored-By: Name <email>`, or null when there is no usable email. */
export function coAuthorTrailer(person: Person | null | undefined): string | null {
  const email = oneLine(person?.email ?? "").replace(/[<>]/g, "");
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  const name = oneLine(person?.name ?? "").replace(/[<>]/g, "") || email.split("@")[0];
  return `Co-Authored-By: ${name} <${email}>`;
}

/**
 * A turn's commit message: a subject from what was asked, then what was
 * done, then the person who asked as co-author.
 */
export function turnCommitMessage(input: { asked: string; done?: string | null; coAuthor?: Person | null }): string {
  const asked = oneLine(input.asked);
  const subject = asked ? (asked.length > 72 ? `${asked.slice(0, 71)}…` : asked) : "Builder turn";
  const parts = [subject];
  const body: string[] = [];
  if (asked.length > 72) body.push(`Asked: ${asked.slice(0, 2000)}`);
  const done = (input.done ?? "").trim();
  if (done) body.push(`Done: ${done.slice(0, 4000)}`);
  if (body.length) parts.push(body.join("\n\n"));
  const trailer = coAuthorTrailer(input.coAuthor);
  if (trailer) parts.push(trailer);
  return `${parts.join("\n\n")}\n`;
}

// Saves refused as moved in a row before giving up: someone would have to
// save the app elsewhere within every one of them.
const SAVE_TRIES = 4;

/**
 * Commit everything the turn changed, save the whole history under an
 * address of its own, and record it as the app's newest version. The saved
 * version it was made on goes with it: when the app has moved on meanwhile,
 * the newer one is merged in and the save made again, and what git cannot
 * merge throws VersionConflict for the builder to solve. Returns null when
 * there was nothing to save: only turns that changed something become
 * commits. Safe to call again after a failure: the commit stays marked as
 * unsaved until Casuro has it.
 */
export async function commitTurn(
  sandbox: Machine,
  sessionId: string,
  input: { asked: string; done?: string | null; coAuthor?: Person | null },
): Promise<{ sha: string; files: string[]; message: string } | null> {
  await initAppRepo(sandbox);
  const left = await conflicts(sandbox);
  if (left.length > 0) throw new VersionConflict(left);
  let files = await changedFiles(sandbox);
  let message = turnCommitMessage(input);
  if (files.length > 0 || (await merging(sandbox))) {
    // From a file, so nothing in the message is ever read by a shell.
    const messagePath = `${APP_DIR}/.casuro-commit-message`;
    await sandbox.files.write(messagePath, message);
    await run(sandbox, `git ${GIT_IDENTITY} add -A`);
    const committed = await run(sandbox, `git ${GIT_IDENTITY} commit -q -F ${messagePath}`);
    await sandbox.files.remove(messagePath).catch(() => undefined);
    if (committed.exitCode !== 0) throw new Error(`git commit failed: ${committed.stderr.slice(-500)}`);
    await markUnsaved(sandbox);
  } else if (await hasUnsaved(sandbox)) {
    message = (await run(sandbox, "git log -1 --format=%B")).stdout.trim() || message;
  } else return null;

  for (let attempt = 1; attempt <= SAVE_TRIES; attempt++) {
    const { getUrl, putUrl, head = null, bundle: key } = await repoUrls(sessionId);
    if (head && !(await holds(sandbox, head))) {
      if (!getUrl) throw new Error("The app's newest version could not be read");
      await mergeVersion(sandbox, getUrl, head);
    }
    if (files.length === 0 && head) {
      files = (await run(sandbox, `git diff --name-only -z ${head} HEAD`)).stdout.split("\0").filter(Boolean);
    }
    const sha = (await run(sandbox, "git rev-parse HEAD")).stdout.trim();
    const bundle = await bundleRepo(sandbox);
    const put = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Blob([bundle as BlobPart]),
    });
    if (!put.ok) throw new Error(`The repository could not be saved (${put.status})`);

    const manifest = await sandbox.files.read(`${APP_DIR}/casuro.json`).catch(() => null);
    // How to use the app, for a playbook made from it (null: it has none).
    const readme = await sandbox.files.read(`${APP_DIR}/README.md`).catch(() => null);
    const saved = (await convexClient().mutation(anyApi.microApps.builder.recordTurn, {
      secret: glueSecret(),
      sessionId,
      sha,
      message: message.trim(),
      files,
      parent: head,
      ...(key ? { bundle: key } : {}),
      neededSecrets: neededSecretsFrom(manifest),
      jobs: declaredJobsFrom(manifest),
      webhooks: webhooksFrom(manifest),
      readme: readme ? readme.slice(0, 20_000) : null,
    })) as { ok: true } | { refused: "moved" } | null;
    if (saved && "refused" in saved) continue;
    await markSaved(sandbox);
    return { sha, files, message };
  }
  throw new Error("The app kept changing somewhere else while this version was saved");
}

// ---------------------------------------------------------------------------
// casuro.json: the owner secrets an app needs

// Names the platform sets on every app; an
// owner secret may not take one of them.
export const PLATFORM_ENV_NAMES = new Set([
  "DATABASE_URL",
  "FLY_DEPLOY_TOKEN",
  "CASURO_APP_ID",
  "CASURO_APP_TOKEN",
  "CASURO_PLATFORM_URL",
  "CASURO_GATEWAY_SECRET",
  "CASURO_SPACE",
  "CASURO_DEV_VISITOR",
  "CASURO_APP_ORIGIN",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_PREFIX",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_SESSION_TOKEN",
]);

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * The owner secrets casuro.json declares, for Secrets to ask for: valid,
 * not the platform's, each once. A missing or unreadable casuro.json
 * declares none.
 */
export function neededSecretsFrom(text: string | null): DeclaredSecret[] {
  if (!text?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (parsed as { secrets?: unknown } | null)?.secrets;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: DeclaredSecret[] = [];
  for (const entry of list) {
    const name = (entry as { name?: unknown } | null)?.name;
    const description = (entry as { description?: unknown } | null)?.description;
    if (typeof name !== "string" || !SECRET_NAME.test(name) || seen.has(name)) continue;
    if (PLATFORM_ENV_NAMES.has(name) || name.startsWith("CASURO_")) continue;
    seen.add(name);
    const routing = entry as { host?: unknown; header?: unknown; format?: unknown };
    const host = typeof routing.host === "string" ? routing.host : undefined;
    const header = typeof routing.header === "string" ? routing.header : undefined;
    const format = typeof routing.format === "string" ? routing.format : undefined;
    const usable = host !== undefined && !routingProblem({ host, header, format });
    out.push({
      name,
      description: typeof description === "string" ? oneLine(description).slice(0, 300) : "",
      ...(usable ? { host, ...(header ? { header } : {}), ...(format ? { format } : {}) } : {}),
    });
  }
  return out;
}

/**
 * An owner secret as casuro.json declares it: its name, what it is for, and
 * where the app sends it: the one `host`, in `header` (Authorization by
 * default), as `format` with {key} where the key goes ("Bearer {key}"), or
 * {key:basic} for the key and a colon in base64 ("Basic {key:basic}").
 * The builder's preview uses that to have the key added at the network
 * edge without ever holding it.
 */
export type DeclaredSecret = { name: string; description: string; host?: string; header?: string; format?: string };

const DECLARED_HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DECLARED_HEADER = /^[A-Za-z0-9-]{1,64}$/;

// Where a format puts the key: as it is, or the key and a colon in base64
// for a Basic header. Mirrors convex microApps/secrets.ts formatSlot.
const KEY_SLOTS = ["{key}", "{key:basic}"];

/** Whether a format holds exactly one slot, of either kind. */
function oneKeySlot(format: string): boolean {
  const held = KEY_SLOTS.filter((slot) => format.includes(slot));
  return held.length === 1 && format.split(held[0]).length === 2;
}

/** Why a secret's host, header or format cannot be used, or null. Mirrors convex microApps/secrets.ts injectionProblem. */
export function routingProblem(s: { host?: string; header?: string; format?: string }): string | null {
  if (!s.host || !DECLARED_HOST.test(s.host)) return "host must be one lowercase hostname, like api.stripe.com (no https://, path, port or wildcard)";
  if (s.header !== undefined && (!DECLARED_HEADER.test(s.header) || ["host", "cookie", "content-length", "transfer-encoding", "connection", "proxy-authorization"].includes(s.header.toLowerCase()))) {
    return "header must be a plain header name such as Authorization or X-Api-Key";
  }
  if (s.format !== undefined && (s.format.length > 200 || /[\r\n]/.test(s.format) || !oneKeySlot(s.format))) {
    return 'format must contain one {key} or one {key:basic}, like "Bearer {key}" or "Basic {key:basic}"';
  }
  return null;
}

/** casuro.json's text with the secret added, or its description and routing updated. */
export function addSecretToManifest(
  text: string | null,
  secret: DeclaredSecret,
  fallbackName = "app",
): string {
  if (!SECRET_NAME.test(secret.name)) {
    throw new Error(`${secret.name} is not a valid secret name: capitals, digits and underscores, starting with a letter`);
  }
  if (PLATFORM_ENV_NAMES.has(secret.name) || secret.name.startsWith("CASURO_")) {
    throw new Error(`${secret.name} is set by the platform; it cannot be an owner secret`);
  }
  let manifest: { name?: unknown; secrets?: unknown; [key: string]: unknown } = {};
  if (text && text.trim()) {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("casuro.json is not an object");
    manifest = parsed as typeof manifest;
  }
  const secrets = Array.isArray(manifest.secrets)
    ? (manifest.secrets as DeclaredSecret[]).filter((s) => s && typeof s.name === "string")
    : [];
  if (secret.host !== undefined) {
    const problem = routingProblem(secret);
    if (problem) throw new Error(`${secret.name}: ${problem}`);
  }
  const entry: DeclaredSecret = {
    name: secret.name,
    description: oneLine(secret.description),
    ...(secret.host ? { host: secret.host } : {}),
    ...(secret.header ? { header: secret.header } : {}),
    ...(secret.format ? { format: secret.format } : {}),
  };
  const at = secrets.findIndex((s) => s.name === secret.name);
  if (at >= 0) secrets[at] = entry;
  else secrets.push(entry);
  return `${JSON.stringify({ ...manifest, name: manifest.name ?? fallbackName, secrets }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// casuro.json: the routes an outside service calls

// One exact path under /api/: segments of letters, digits, `-`, `_` and
// `.`, none starting with a dot, so no `.` or `..` segment, no empty one and
// no trailing slash. Mirrors convex microApps/webhooks.ts.
export const WEBHOOK_PATH = /^\/api(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;
export const MAX_WEBHOOK_PATH = 120;
export const MAX_WEBHOOKS = 10;

/** Why a path cannot be a webhook route, or null. */
export function webhookPathProblem(path: string): string | null {
  if (path.length > MAX_WEBHOOK_PATH) return `a webhook path is at most ${MAX_WEBHOOK_PATH} characters`;
  if (!WEBHOOK_PATH.test(path)) {
    return "a webhook path is one exact path under /api/, like /api/webhooks/ashby: letters, digits, - _ and ., no query, no trailing slash";
  }
  return null;
}

/**
 * The webhook routes casuro.json declares: valid, each once, at most ten.
 * A missing or unreadable casuro.json declares none.
 */
export function webhooksFrom(text: string | null): string[] {
  if (!text?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (parsed as { webhooks?: unknown } | null)?.webhooks;
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string" || webhookPathProblem(entry) || out.includes(entry)) continue;
    out.push(entry);
    if (out.length === MAX_WEBHOOKS) break;
  }
  return out;
}

/** casuro.json's text with the webhook route added (once). */
export function addWebhookToManifest(text: string | null, path: string, fallbackName = "app"): string {
  const problem = webhookPathProblem(path);
  if (problem) throw new Error(`${path}: ${problem}`);
  let manifest: { name?: unknown; webhooks?: unknown; [key: string]: unknown } = {};
  if (text && text.trim()) {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("casuro.json is not an object");
    manifest = parsed as typeof manifest;
  }
  const webhooks = Array.isArray(manifest.webhooks)
    ? (manifest.webhooks as unknown[]).filter((w): w is string => typeof w === "string")
    : [];
  // A job route is Casuro's clock's alone; it is never also opened to outside services.
  if (sameRoute(path, declaredJobsFrom(text).map((j) => j.path))) {
    throw new Error(`${path} is declared as a job; a webhook needs a route of its own`);
  }
  if (!webhooks.includes(path)) {
    if (webhooks.length >= MAX_WEBHOOKS) throw new Error(`An app declares at most ${MAX_WEBHOOKS} webhook routes`);
    webhooks.push(path);
  }
  return `${JSON.stringify({ ...manifest, name: manifest.name ?? fallbackName, webhooks }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// casuro.json: the job routes an app declares.
// The platform's rules are apps/web/convex/microApps/jobs.ts, which
// cleans what is sent again; the starter's scripts/check-jobs.mjs checks the
// same ones before a build.

/** Whether `path` is one of `paths`, case aside, as the gateway compares a job path. */
function sameRoute(path: string, paths: readonly string[]): boolean {
  return paths.some((p) => p.toLowerCase() === path.toLowerCase());
}

/** A job route as casuro.json declares it: a schedule when `every` is set ("5m" to "24h"). */
export type DeclaredJob = { path: string; every?: string };

export const MAX_DECLARED_JOBS = 10;
const MAX_JOB_PATH = 120;
const JOB_PATH = /^\/api(\/[A-Za-z0-9_.-]+)+$/;
const EVERY = /^(\d{1,4})(m|h)$/;

/** Why a job route cannot be declared, or null. */
export function jobProblem(job: DeclaredJob): string | null {
  if (job.path.length > MAX_JOB_PATH || !JOB_PATH.test(job.path) || job.path.split("/").some((s) => s === "." || s === "..")) {
    return `a job path starts with /api/, has only letters, digits, - _ . and /, and is at most ${MAX_JOB_PATH} characters`;
  }
  if (job.every !== undefined) {
    const match = EVERY.exec(job.every);
    const minutes = match ? Number(match[1]) * (match[2] === "h" ? 60 : 1) : 0;
    if (minutes < 5 || minutes > 24 * 60) return '"every" is minutes or hours, from "5m" to "24h", like "15m" or "1h"';
  }
  return null;
}

/** The job routes casuro.json declares: valid, each once, at most ten. A missing or unreadable casuro.json declares none. */
export function declaredJobsFrom(text: string | null): DeclaredJob[] {
  if (!text?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (parsed as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: DeclaredJob[] = [];
  for (const entry of list) {
    if (out.length >= MAX_DECLARED_JOBS) break;
    const path = (entry as { path?: unknown } | null)?.path;
    const every = (entry as { every?: unknown } | null)?.every;
    if (typeof path !== "string" || seen.has(path)) continue;
    const job: DeclaredJob = typeof every === "string" ? { path, every } : { path };
    if (jobProblem(job)) continue;
    seen.add(path);
    out.push(job);
  }
  return out;
}

/** casuro.json's text with the job route added, or its schedule changed. */
export function addJobToManifest(text: string | null, job: DeclaredJob, fallbackName = "app"): string {
  const problem = jobProblem(job);
  if (problem) throw new Error(`${job.path}: ${problem}`);
  let manifest: { name?: unknown; jobs?: unknown; [key: string]: unknown } = {};
  if (text && text.trim()) {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("casuro.json is not an object");
    manifest = parsed as typeof manifest;
  }
  const jobs = Array.isArray(manifest.jobs)
    ? (manifest.jobs as DeclaredJob[]).filter((j) => j && typeof j.path === "string")
    : [];
  // A webhook route is open to outside services; a job's needs a route of its own.
  if (sameRoute(job.path, webhooksFrom(text))) {
    throw new Error(`${job.path} is declared as a webhook; a job needs a route of its own`);
  }
  const entry: DeclaredJob = job.every ? { path: job.path, every: job.every } : { path: job.path };
  const at = jobs.findIndex((j) => j.path === job.path);
  if (at >= 0) jobs[at] = entry;
  else if (jobs.length >= MAX_DECLARED_JOBS) throw new Error(`An app declares at most ${MAX_DECLARED_JOBS} jobs`);
  else jobs.push(entry);
  return `${JSON.stringify({ ...manifest, name: manifest.name ?? fallbackName, secrets: manifest.secrets ?? [], jobs }, null, 2)}\n`;
}
