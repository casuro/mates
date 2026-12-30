// The builder's page builders: up to four copies of it writing separate
// pages of one app at the same time.
// The builder writes what they share, then hands each one a
// piece with Flue's own task tool; Flue runs the tasks of one step side by
// side, in the same sandbox, on the builder's own model.
//
// What each may touch is held here, not left to its prompt. A task's
// briefing names its files; they are claimed as the task starts, two claims
// may not overlap, and every write, removal and command a task makes goes
// through `guardProject`, which knows the task it came from. A page builder
// has none of the builder's own tools, so it cannot commit, publish, or
// change the database, the packages or a shared file.
//
// Its model calls are booked as every task's are (./observer.ts): to the
// app's session, so to the same app and person as the builder's. The
// person's credits are asked about as each one starts and again as it
// works, and Stop ends it with the reply it belongs to.

import { AsyncLocalStorage } from "node:async_hooks";
import { posix } from "node:path";
import { instrument } from "@flue/runtime";
import type { FlueInstrumentation, Sandbox } from "@flue/runtime";
import * as told from "./prompts/page-builders";

/** What a page builder is called on the task tool. */
export const PAGE_BUILDER = "page_builder";
export const MAX_AT_ONCE = 4;
export const MAX_PER_REPLY = 8;
const MAX_FILES = 12;
export const TIME_LIMIT_MS = 6 * 60_000;
const CREDIT_CHECK_MS = 60_000;

/**
 * Whether builders on this server may use page builders. Off unless set, so
 * builds with and without them can be compared before it is turned on.
 */
export function helpersOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.APP_BUILDER_HELPERS === "on";
}

// ---------------------------------------------------------------------------
// A briefing and the files it names

export interface Briefing {
  title: string;
  /** Paths from the project's root; a folder ends in "/". */
  files: string[];
}

/** Everything the builder keeps for itself, though it sits where pages do. */
const SHARED = ["src/app/layout.tsx", "src/app/globals.css", "src/app/%5Fcasuro/", "src/components/ui/"];

const covers = (entry: string, path: string) => entry === path || (entry.endsWith("/") && path.startsWith(entry));
const overlap = (a: string, b: string) => covers(a, b) || covers(b, a);

function cleanPath(raw: string): string {
  const text = raw.trim().replace(/^[`"']|[`"',]+$/g, "").replace(/^\/home\/user\/app\//, "");
  const path = posix.normalize(text);
  // A name with no extension is a folder, "[...slug]" included.
  return path.endsWith("/") || /\.\w+$/.test(path) ? path : `${path}/`;
}

// The line the files follow, as models write it: "FILES:", "**Files:**",
// "## Files", "Files you may write:" or "- FILES (only these):".
const FILES_LINE = /^\s*(?:[-*]\s+)?[#*\s]*files\b(?:\**\s*$|[^:\n]{0,40}:\**)/i;

/**
 * Reads a task's briefing: its name on the first line, then "FILES:" with
 * one path a line. Throws, in words for the builder, when it cannot be used.
 */
export function readBriefing(prompt: string): Briefing {
  const lines = prompt.split("\n");
  const title = lines.find((line) => line.trim())?.trim() ?? "";
  const at = lines.findIndex((line) => FILES_LINE.test(line));
  const shape = 'Start the briefing with the piece\'s name on a line of its own, then a line "FILES:" and under it one path a line.';
  if (at === -1 || FILES_LINE.test(title)) throw new Error(`Not started. ${shape}`);
  const files: string[] = [];
  const inline = lines[at].replace(FILES_LINE, "").trim();
  if (inline) files.push(...inline.split(",").filter((part) => part.trim()).map(cleanPath));
  for (const line of lines.slice(at + 1)) {
    if (!line.trim() && files.length === 0) continue;
    // A bullet's first word, whatever is said after it; or a line that is only a path.
    const path = /^\s*[-*]\s+(\S+)/.exec(line)?.[1] ?? /^\s*(\S*\/\S*)\s*$/.exec(line)?.[1];
    if (!path) break;
    files.push(cleanPath(path));
  }
  if (files.length === 0) throw new Error(`Not started: it names no files. ${shape}`);
  if (files.length > MAX_FILES) throw new Error(`Not started: it names ${files.length} paths, and the most is ${MAX_FILES}. Name a folder, or split the piece.`);
  for (const file of files) {
    const inside = ["src/app/", "src/components/"].some((root) => file.startsWith(root) && file !== root);
    if (!inside || SHARED.some((shared) => overlap(shared, file))) {
      throw new Error(
        `Not started: ${file} is not a page builder's to write. Give it files or folders of its own inside src/app/ or src/components/; the root layout, globals.css, components/ui, the schema, the packages and everything outside those two folders stay with you.`,
      );
    }
  }
  return { title, files: [...new Set(files)] };
}

// ---------------------------------------------------------------------------
// Claims

interface Claim extends Briefing {
  sessionId: string;
  prompt: string;
  state: "waiting" | "working" | "ended";
  /** Why the person paying may not spend more, or null. */
  mayNotSpend: () => Promise<string | null>;
}

// On globalThis to survive dev module reloads, as the builder's own maps do.
const held = ((globalThis as { __casuroPageBuilders?: { claims: Map<string, Claim[]>; tasks: Map<string, Claim | null> } }).__casuroPageBuilders ??= {
  // The page builders of each session's reply.
  claims: new Map<string, Claim[]>(),
  // Every task this process started: its claim, or null for any other sub-agent.
  tasks: new Map<string, Claim | null>(),
});

const claimsOf = (sessionId: string) => held.claims.get(sessionId) ?? [];
const workingIn = (sessionId: string) => claimsOf(sessionId).filter((claim) => claim.state === "working");

/** Claims a briefing's files as its task starts. Throws, in words for the builder, when it may not start. */
export function claimFiles(sessionId: string, prompt: string, mayNotSpend: () => Promise<string | null>): Briefing {
  const briefing = readBriefing(prompt);
  // The same briefing again is the same task, picked up after a restart.
  const claims = claimsOf(sessionId).filter((claim) => claim.prompt !== prompt);
  const active = claims.filter((claim) => claim.state !== "ended");
  if (active.length >= MAX_AT_ONCE) throw new Error(`Not started: ${MAX_AT_ONCE} page builders are the most at once. Do this piece yourself, or hand it over when one is done.`);
  if (claims.length >= MAX_PER_REPLY) throw new Error(`Not started: you have used ${MAX_PER_REPLY} page builders for this request. Do this piece yourself.`);
  for (const claim of active) {
    const clash = briefing.files.find((file) => claim.files.some((other) => overlap(file, other)));
    if (clash) throw new Error(`Not started: ${clash} already belongs to "${claim.title}". Two page builders never share a file.`);
  }
  held.claims.set(sessionId, [...claims, { ...briefing, sessionId, prompt, state: "waiting", mayNotSpend }]);
  return briefing;
}

/** A new request starts with no page builders. */
export function resetClaims(sessionId: string): void {
  // Marked, not only dropped: a write still on its way is refused by its task's claim.
  for (const claim of claimsOf(sessionId)) claim.state = "ended";
  held.claims.delete(sessionId);
}

/** Why the builder must wait before it commits, checks or restarts, or null. */
export function helpersBusy(sessionId: string): string | null {
  const active = claimsOf(sessionId).filter((claim) => claim.state !== "ended");
  return active.length ? `Not now: ${active.map((claim) => `"${claim.title}"`).join(", ")} still being built. Do this once every page builder has answered.` : null;
}

// ---------------------------------------------------------------------------
// The tasks as Flue runs them

const inTask = new AsyncLocalStorage<string>();
const MAX_TASKS_KEPT = 2000;

function ended(claim: Claim, why: string): Error {
  return new Error(
    `"${claim.title}" stopped: ${why} Its files (${claim.files.join(", ")}) are yours again and may be half written: read them and finish the piece yourself.`,
  );
}

/** Runs one page builder until it answers, its time is up or the credits are gone. */
async function withinLimits<T>(claim: Claim, next: () => Promise<T>, timeMs: number, checkMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checks: ReturnType<typeof setInterval> | undefined;
  try {
    // A check that cannot be made is a no here: the builder can carry on alone.
    const refused = await claim.mayNotSpend().catch(() => "the credits could not be checked");
    if (refused) throw ended(claim, `${refused}.`);
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(ended(claim, `it ran out of time (${Math.round(timeMs / 60_000)} minutes).`)), timeMs);
      // One that fails halfway costs nothing: the time limit still holds.
      checks = setInterval(() => void claim.mayNotSpend().then((why) => why && reject(ended(claim, `${why}.`)), () => {}), checkMs);
    });
    const work = next().catch((error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw ended(claim, `${error instanceof Error ? error.message : String(error)}.`);
    });
    // Flue closes the task, and with it the model call under way, once this rejects.
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    clearInterval(checks);
    claim.state = "ended";
  }
}

interface TaskEvent {
  type: string;
  taskId?: string;
  agent?: string;
  prompt?: string;
  instanceId?: string;
}

/** Follows every task from start to end. Limits can be given for tests. */
export function taskWatcher({ timeMs = TIME_LIMIT_MS, checkMs = CREDIT_CHECK_MS } = {}): FlueInstrumentation {
  return {
    key: Symbol.for("casuro.page-builders"),
    // Heard before the task's first step: Flue tells its observers in line.
    observe(event) {
      const e = event as TaskEvent;
      if (!e.taskId || (e.type !== "task_start" && e.type !== "task")) return;
      if (e.type === "task") {
        const claim = held.tasks.get(e.taskId);
        if (claim) claim.state = "ended";
        return;
      }
      if (held.tasks.has(e.taskId)) return; // heard already, by another watcher
      const waiting = e.instanceId ? claimsOf(e.instanceId) : [...held.claims.values()].flat();
      const claim = e.agent === PAGE_BUILDER ? waiting.find((c) => c.state === "waiting" && c.prompt === e.prompt) : undefined;
      if (claim) claim.state = "working";
      if (held.tasks.size >= MAX_TASKS_KEPT) held.tasks.delete(held.tasks.keys().next().value!);
      held.tasks.set(e.taskId, claim ?? null);
    },
    interceptor(operation, ctx, next) {
      if (operation.type === "tool" && ctx.taskId) return inTask.run(ctx.taskId, next);
      const claim = operation.type === "task" ? held.tasks.get(operation.taskId) : null;
      return claim ? withinLimits(claim, next, timeMs, checkMs) : next();
    },
    dispose() {},
  };
}

/** Once per process: Flue refuses a second watcher of the same kind. */
let watching: ReturnType<typeof instrument> | undefined;
export const watchTasks = () => (watching ??= instrument(taskWatcher()));

// ---------------------------------------------------------------------------
// The guard on the project

/**
 * Whether a command only reads, as its words. A page builder's shell is for
 * looking: anything it cannot be sure of is refused.
 */
export function commandProblem(command: string): string | null {
  const no = "A page builder's shell only reads: ls, cat, head, tail, wc, grep, find, `bun scripts/visit.mjs /path` and `bunx eslint <files>`, joined with | at most. Write with the write and edit tools, and leave everything else to the builder.";
  const text = command.trim().replace(/^cd \/home\/user\/app\s*&&\s*/, "");
  const parts: string[][] = [[]];
  let word: string | null = null;
  let quote: string | null = null;
  const endWord = () => {
    if (word !== null) parts[parts.length - 1].push(word);
    word = null;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (quote === '"' && (c === "$" || c === "`")) return no;
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (word === null && /^2>(\/dev\/null|&1)(?=\s|\||$)/.test(text.slice(i))) {
      i += text.startsWith("2>&1", i) ? 3 : "2>/dev/null".length - 1;
    } else if (c === "\\" && text[i + 1] === "'") {
      word = `${word ?? ""}'`;
      i++;
    } else if (/[;&<>()`$\\\n]/.test(c)) return no;
    else if (c === "|") {
      if (text[i + 1] === "|") return no;
      endWord();
      parts.push([]);
    } else if (/\s/.test(c)) endWord();
    else word = `${word ?? ""}${c}`;
  }
  if (quote) return no;
  endWord();
  const reads = parts.every(([name, ...args]) => {
    const has = (pattern: RegExp) => args.some((arg) => pattern.test(arg));
    if (["ls", "cat", "head", "wc", "grep", "pwd"].includes(name)) return true;
    if (name === "tail") return !has(/^(-[a-zA-Z]*[fF]|--follow|--retry)/);
    if (name === "find") return !has(/^-(exec|ok|delete|fprint|fls)/);
    // The grep tool's own, when the sandbox has it.
    if (name === "rg") return !has(/^--(pre|hostname-bin)/);
    if (name === "bun" || name === "node") return args[0] === "scripts/visit.mjs" && !has(/^--(method|data|job)/);
    if (name === "bunx") return args[0] === "eslint" && args.length > 1 && !has(/^-/);
    return false;
  });
  return reads ? null : no;
}

/** The project's sandbox, holding each page builder to its own files and the builder off theirs. */
export function guardProject(sandbox: Sandbox, sessionId: string): Sandbox {
  // The page builder asking, or null for the builder and its other sub-agents.
  const asking = (): Claim | null => {
    const taskId = inTask.getStore();
    if (!taskId) return null;
    const claim = held.tasks.get(taskId);
    if (claim?.state === "working") return claim;
    // Over, or picked up after a restart, when nothing says whose task it
    // is but a claim made again and never started: it may only report.
    const unknown = claim === undefined && claimsOf(sessionId).some((c) => c.state === "waiting");
    if (claim || unknown) throw new Error("This piece of work is over and its files are the builder's again. Change nothing more: answer now with what is done and what is left.");
    return null;
  };
  const mayChange = (path: string) => {
    const claim = asking();
    const file = posix.relative(sandbox.cwd, sandbox.resolvePath(path));
    if (claim) {
      if (claim.files.some((entry) => covers(entry, file) || entry === `${file}/`)) return;
      throw new Error(`${file} is not one of your files (${claim.files.join(", ")}). Leave it as it is, and say in your answer what the builder must change there.`);
    }
    const holder = workingIn(sessionId).find((c) => c.files.some((entry) => overlap(entry, file) || entry.startsWith(`${file}/`)));
    if (holder) throw new Error(`${file} belongs to "${holder.title}" until it has answered.`);
  };
  return {
    ...sandbox,
    async writeFile(path, content) {
      mayChange(path);
      return sandbox.writeFile(path, content);
    },
    async mkdir(path, options) {
      mayChange(path);
      return sandbox.mkdir(path, options);
    },
    async rm(path, options) {
      mayChange(path);
      return sandbox.rm(path, options);
    },
    async exec(command, options) {
      const problem = asking() ? commandProblem(command) : null;
      if (problem) throw new Error(problem);
      return sandbox.exec(command, options);
    },
  };
}

// ---------------------------------------------------------------------------
// What each is told

export const PAGE_BUILDER_ABOUT = told.PAGE_BUILDER_ABOUT;
export const pageBuilderPrompt = (briefing: Briefing): string => told.pageBuilderPrompt(briefing, Math.round(TIME_LIMIT_MS / 60_000));

/** What the builder is told about sharing an app out. */
export const SHARING_WORK = told.sharingWork(PAGE_BUILDER, MAX_AT_ONCE);

// ---------------------------------------------------------------------------
// The project in the prompt

/** Lists the project's files and prints its schema, for `projectSection`. */
export const PROJECT_COMMAND = "git ls-files -co --exclude-standard | grep -vE '^(drizzle/meta|public/generated)/' | head -300; echo @@schema; head -c 12000 src/db/schema.ts";

/** What the builder would otherwise spend its first steps reading. */
export function projectSection(output: string): string {
  const [files, schema = ""] = output.split("@@schema\n");
  if (!files.trim()) return "";
  return `\n\n## THE PROJECT AS THIS TURN STARTED\n\nNo need to list or read these again before you begin; read a file before you edit it.\n\nFiles:\n${files.trim()}\n\nsrc/db/schema.ts:\n\`\`\`ts\n${schema.trim()}\n\`\`\``;
}
