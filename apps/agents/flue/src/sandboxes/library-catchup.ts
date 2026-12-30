import { existsSync, readFileSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { OPTIONAL_PLATFORM_FILES, PLATFORM_FILE_VERSIONS } from "./platform-files";
import { PRODUCT_NAME, PRODUCT_NAMES } from "../instance";

// An app keeps the starter files it was made with, but the builder reads the
// guide of the current starter every turn.
// Before a builder works on an older app, the parts of
// the starter that are Casuro's are brought up to the starter's, once per
// sandbox: the optional platform files, the export lines of
// src/casuro/index.ts, and the check scripts with their steps in
// package.json "check". Nothing here names a file: a library file added to
// OPTIONAL_PLATFORM_FILES, an export added to index.ts, or a check-*.mjs
// run by the starter's "check" is covered as it is.

export const INDEX_PATH = "src/casuro/index.ts";
export const PACKAGE_PATH = "package.json";
// The steps of "check" that are Casuro's: only these are ever added.
const CASURO_STEP = /^bun run (check-[a-z0-9-]+)$/;
const SCRIPT_FILE = /^node (scripts\/check-[a-z0-9-]+\.mjs)$/;
const RELATIVE_IMPORT = /(?:import|export)\s[^'"]*?from\s*['"](\.\/[^'"]+\.mjs)['"]/g;

/** What the starter holds of Casuro's library, read once from its folder. */
export interface StarterLibrary {
  // Optional platform files and check scripts, by path in the app.
  files: Record<string, string>;
  // The check scripts among them: any copy that differs is replaced.
  scripts: string[];
  index: string;
  packageScripts: Record<string, string>;
}

/**
 * The starter's library, from its folder: every optional platform file, and
 * every scripts/check-*.mjs its "check" runs, with the scripts those import.
 */
export function readStarterLibrary(dir: string = resolve(process.cwd(), "template-app")): StarterLibrary {
  const read = (path: string) => readFileSync(join(dir, path), "utf8");
  const files: Record<string, string> = {};
  for (const path of OPTIONAL_PLATFORM_FILES) files[path] = read(path);
  const pkg = JSON.parse(read(PACKAGE_PATH)) as { scripts?: Record<string, string> };
  const packageScripts = pkg.scripts ?? {};
  const scripts: string[] = [];
  const add = (path: string) => {
    if (scripts.includes(path) || !existsSync(join(dir, path))) return;
    scripts.push(path);
    const text = read(path);
    files[path] = text;
    for (const match of text.matchAll(RELATIVE_IMPORT)) add(posix.join(posix.dirname(path), match[1]));
  };
  for (const step of checkSteps(packageScripts.check)) {
    const name = CASURO_STEP.exec(step)?.[1];
    const file = name ? SCRIPT_FILE.exec(packageScripts[name] ?? "")?.[1] : undefined;
    if (file) add(file);
  }
  return { files, scripts, index: read(INDEX_PATH), packageScripts };
}

// ---------------------------------------------------------------------------
// What the app holds: one command, its output parsed

const SANDBOX_MARK = "@@casuro";

function quote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The one command run in the app's checkout: each library file's sha256 (or
 * MISSING), then index.ts and package.json in base64 after a B (so an
 * empty file is not a missing one), then git's list of
 * uncommitted paths.
 */
export function libraryReportCommand(starter: StarterLibrary): string {
  const sums = Object.keys(starter.files)
    .map((f) => `if [ -f ${quote(f)} ]; then sha256sum ${quote(f)}; else echo 'MISSING  ${f}'; fi`)
    .join("; ");
  const encoded = (label: string, path: string) =>
    `echo '${SANDBOX_MARK} ${label}'; if [ -f ${quote(path)} ]; then printf B; base64 < ${quote(path)} | tr -d '\\n'; echo; else echo MISSING; fi`;
  return `${sums}; ${encoded("index", INDEX_PATH)}; ${encoded("package", PACKAGE_PATH)}; echo '${SANDBOX_MARK} dirty'; git status --porcelain`;
}

/** The app's side of the comparison. */
export interface AppLibrary {
  // sha256 by path; absent when the file is missing.
  hashes: Record<string, string>;
  index: string | null;
  packageJson: string | null;
  // Paths with uncommitted changes.
  dirty: string[];
}

/** That command's output, read. */
export function parseLibraryReport(output: string): AppLibrary {
  const hashes: Record<string, string> = {};
  const dirty: string[] = [];
  const blocks: Record<string, string | null> = {};
  let section: string | null = null;
  for (const raw of output.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith(`${SANDBOX_MARK} `)) {
      section = line.slice(SANDBOX_MARK.length + 1).trim();
      continue;
    }
    if (section === null) {
      const match = /^(\S+)\s+\*?(\S+)$/.exec(line.trim());
      if (match && match[1] !== "MISSING") hashes[match[2]] = match[1];
    } else if (section === "dirty") {
      // "XY path" or "XY old -> new"; the path is what follows the status.
      const path = line.slice(3).split(" -> ").pop()?.trim();
      if (path) dirty.push(path.replace(/^"|"$/g, ""));
    } else if (!(section in blocks) && (line === "MISSING" || line.startsWith("B"))) {
      blocks[section] = line === "MISSING" ? null : Buffer.from(line.slice(1), "base64").toString("utf8");
    }
  }
  return { hashes, index: blocks.index ?? null, packageJson: blocks.package ?? null, dirty };
}

// ---------------------------------------------------------------------------
// src/casuro/index.ts: the starter's exports the app lacks

type ExportLine = { line: string; from: string | null; names: { name: string; type: boolean }[] };

// `export { a, b as c, type D } from "./x";`, `export type { E } from "./y";`,
// `export const f = ...`, `export function g`, `export * from "./z"`.
function readExports(text: string): ExportLine[] {
  const out: ExportLine[] = [];
  const re = /^export\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?|^export\s+\*\s+from\s*['"]([^'"]+)['"];?|^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm;
  for (const match of text.matchAll(re)) {
    if (match[2] !== undefined) {
      const allType = Boolean(match[1]);
      const names = match[2]
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const type = allType || part.startsWith("type ");
          const bare = part.replace(/^type\s+/, "");
          return { name: bare.split(/\s+as\s+/).pop()!.trim(), type };
        });
      out.push({ line: match[0], from: match[3], names });
    } else if (match[4] !== undefined) {
      out.push({ line: match[0], from: match[4], names: [] });
    } else if (match[5] !== undefined) {
      out.push({ line: match[0], from: null, names: [{ name: match[5], type: false }] });
    }
  }
  return out;
}

// The specifier of each name in a starter line, as written there.
function specsOf(line: string): Map<string, string> {
  const specs = new Map<string, string>();
  const inner = /\{([^}]*)\}/.exec(line)?.[1] ?? "";
  for (const part of inner.split(",").map((p) => p.trim()).filter(Boolean)) {
    specs.set(part.replace(/^type\s+/, "").split(/\s+as\s+/).pop()!.trim(), part);
  }
  return specs;
}

/**
 * The app's index.ts with each export of the starter's it lacks added at the
 * end, and the names added. The app's own lines are never changed: a line
 * of the starter's whose names the app partly exports adds only the rest.
 */
export function mergeIndex(
  appIndex: string | null,
  starterIndex: string,
): { text: string; added: string[]; modules: string[] } {
  if (appIndex === null) {
    const all = readExports(starterIndex).filter((e) => e.from !== null);
    return { text: starterIndex, added: all.flatMap((e) => e.names.map((n) => n.name)), modules: all.map((e) => e.from!) };
  }
  const app = readExports(appIndex);
  const exported = new Set(app.flatMap((e) => e.names.map((n) => n.name)));
  const starAll = new Set(app.filter((e) => e.names.length === 0 && e.from).map((e) => e.from));
  const lines: string[] = [];
  const added: string[] = [];
  const modules: string[] = [];
  for (const entry of readExports(starterIndex)) {
    if (entry.from === null) continue;
    if (entry.names.length === 0) {
      if (!starAll.has(entry.from)) {
        lines.push(entry.line.replace(/;?$/, ";"));
        modules.push(entry.from);
      }
      continue;
    }
    const missing = entry.names.filter((n) => !exported.has(n.name));
    if (missing.length === 0) continue;
    if (missing.length === entry.names.length) {
      lines.push(entry.line.replace(/;?$/, ";"));
    } else {
      const specs = specsOf(entry.line);
      const typeOnly = /^export\s+type\s+\{/.test(entry.line);
      const parts = missing.map((n) => specs.get(n.name) ?? n.name).join(", ");
      lines.push(`export ${typeOnly ? "type " : ""}{ ${parts} } from "${entry.from}";`);
    }
    for (const n of missing) {
      added.push(n.name);
      exported.add(n.name);
    }
    modules.push(entry.from);
  }
  if (lines.length === 0) return { text: appIndex, added, modules };
  const base = appIndex.endsWith("\n") ? appIndex : `${appIndex}\n`;
  return { text: `${base}${lines.join("\n")}\n`, added, modules };
}

// ---------------------------------------------------------------------------
// package.json: the starter's check steps the app lacks

function checkSteps(check: string | undefined): string[] {
  return (check ?? "")
    .split("&&")
    .map((step) => step.trim())
    .filter(Boolean);
}

/**
 * The app's package.json with each of the starter's `bun run check-*` steps
 * it lacks put into "check" where the starter has it (before the next of the
 * starter's steps the app also runs), and the matching "scripts" entries
 * the app lacks. The app's own steps and scripts are kept as they are, but
 * for a check from before the starter used Bun, whose steps Bun now runs.
 * Null when nothing changes, or the app's package.json cannot be read.
 */
/** Casuro check steps that replace an older plain step an app may still run. */
const REPLACES: Record<string, string> = {
  "bun run check-build": "bun run build",
};

export function mergePackageJson(
  appText: string | null,
  starterScripts: Record<string, string>,
): { text: string; steps: string[] } | null {
  if (appText === null) return null;
  let pkg: { scripts?: Record<string, string> } & Record<string, unknown>;
  try {
    pkg = JSON.parse(appText);
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return null;
  const scripts: Record<string, string> = { ...(pkg.scripts ?? {}) };
  const starterSteps = checkSteps(starterScripts.check);
  const hadCheck = typeof scripts.check === "string" && scripts.check.trim() !== "";
  const steps = hadCheck ? checkSteps(scripts.check).map((s) => s.replace(/^npm run /, "bun run ")) : [];
  const onBun = hadCheck && /(^|&&)\s*npm run /.test(scripts.check);
  const addedSteps: string[] = [];

  if (!hadCheck) {
    steps.push(...starterSteps);
    addedSteps.push(...starterSteps.filter((s) => CASURO_STEP.test(s)));
  } else {
    starterSteps.forEach((step, i) => {
      if (!CASURO_STEP.test(step) || steps.includes(step)) return;
      // A Casuro step that does the work of an older plain one takes its
      // place, so the app does not do that work twice (check-build is the
      // production build, with no variables, as a release builds).
      const older = REPLACES[step];
      if (older && steps.includes(older) && !starterSteps.includes(older)) {
        steps.splice(steps.indexOf(older), 1, step);
        addedSteps.push(step);
        return;
      }
      const next = starterSteps.slice(i + 1).find((s) => steps.includes(s));
      const prev = starterSteps.slice(0, i).reverse().find((s) => steps.includes(s));
      if (next) steps.splice(steps.indexOf(next), 0, step);
      else if (prev) steps.splice(steps.indexOf(prev) + 1, 0, step);
      else steps.push(step);
      addedSteps.push(step);
    });
  }

  // The scripts each check step runs, where the app has none of that name.
  const newScripts: Record<string, string> = {};
  for (const step of steps) {
    const name = CASURO_STEP.exec(step)?.[1];
    if (name && scripts[name] === undefined && starterScripts[name] !== undefined) newScripts[name] = starterScripts[name];
  }
  if (!onBun && addedSteps.length === 0 && Object.keys(newScripts).length === 0) return null;

  // New entries sit just before "check", as in the starter.
  const nextScripts: Record<string, string> = {};
  const placed = () => Object.assign(nextScripts, newScripts);
  let done = false;
  for (const [key, value] of Object.entries(scripts)) {
    if (key === "check" && !done) {
      placed();
      done = true;
    }
    nextScripts[key] = key === "check" ? steps.join(" && ") : value;
  }
  if (!done) {
    placed();
    nextScripts.check = steps.join(" && ");
  }
  const indent = /^\{\n( +|\t)/.exec(appText)?.[1] ?? "  ";
  const text = `${JSON.stringify({ ...pkg, scripts: nextScripts }, null, indent)}\n`;
  return { text, steps: addedSteps.map((s) => CASURO_STEP.exec(s)![1]) };
}

// ---------------------------------------------------------------------------
// The plan: what to write, and what to tell

export interface LibraryUpdate {
  writes: { path: string; data: string }[];
  // Files written whole from the starter.
  files: string[];
  // Names index.ts now exports that it did not, and the modules they come from.
  exports: string[];
  modules: string[];
  // Check scripts "check" now runs that it did not.
  steps: string[];
  // Paths left alone because they hold uncommitted work.
  skipped: string[];
}

/** What to write in the app, from what it holds; nothing when it is up to date. */
export function planLibraryUpdate(starter: StarterLibrary, app: AppLibrary, hash: (text: string) => string): LibraryUpdate {
  const writes: { path: string; data: string }[] = [];
  const files: string[] = [];
  const skipped: string[] = [];
  const dirty = new Set(app.dirty);
  const write = (path: string, data: string): boolean => {
    if (dirty.has(path)) {
      skipped.push(path);
      return false;
    }
    writes.push({ path, data });
    return true;
  };

  for (const [path, data] of Object.entries(starter.files)) {
    const held = app.hashes[path];
    // A platform file is one of its known versions, else it could never be
    // released; a check script is the starter's own copy, else it checks
    // against rules that are not the platform's any more.
    const known = starter.scripts.includes(path) ? [hash(data)] : (PLATFORM_FILE_VERSIONS[path] ?? [hash(data)]);
    if (held && known.includes(held)) continue;
    if (write(path, data)) files.push(path);
  }

  let exports: string[] = [];
  let modules: string[] = [];
  const index = mergeIndex(app.index, starter.index);
  if (index.text !== app.index && write(INDEX_PATH, index.text)) {
    exports = index.added;
    modules = index.modules;
  }

  let steps: string[] = [];
  const pkg = mergePackageJson(app.packageJson, starter.packageScripts);
  if (pkg && write(PACKAGE_PATH, pkg.text)) steps = pkg.steps;

  return { writes, files, exports, modules, steps, skipped };
}

// What the update is called: the modules whose exports were added and the
// check scripts now run ("jobs, webhooks"), else the files written.
export function updateTopics(update: LibraryUpdate): string[] {
  const topics: string[] = [];
  const add = (t: string) => {
    if (t && !topics.includes(t)) topics.push(t);
  };
  for (const from of update.modules) add(basename(from).replace(/\.[^.]+$/, ""));
  for (const step of update.steps) add(step.replace(/^check-/, ""));
  if (topics.length === 0) for (const file of update.files) add(basename(file).replace(/\.[^.]+$/, "").replace(/^check-/, ""));
  if (topics.length === 0) add("exports");
  return topics;
}

/** The commit's message: a title naming what came, then the files. */
export function libraryCommitMessage(update: LibraryUpdate): string {
  const paths = update.writes.map((w) => `- ${w.path}`).join("\n");
  return `${PRODUCT_NAME} library update: ${updateTopics(update).join(", ")}\n\nBrought up to the current starter:\n${paths}\n`;
}

/** What the builder is told for the turn: one or two lines. */
export function libraryNote(update: LibraryUpdate, sha: string | null): string {
  const parts: string[] = [];
  if (update.files.length) parts.push(`wrote ${update.files.join(", ")}`);
  if (update.exports.length) parts.push(`@/casuro now exports ${update.exports.join(", ")}`);
  if (update.steps.length) parts.push(`bun run check now runs ${update.steps.join(", ")}`);
  const commit = sha ? ` (commit ${sha.slice(0, 7)})` : "";
  return `This app was made from an older starter, so ${PRODUCT_NAMES} library was brought up to the current one before this turn${commit}: ${parts.join("; ")}.\nUse it as AGENTS.md describes; never write your own version of a file in src/casuro/ or scripts/check-*.mjs.`;
}
