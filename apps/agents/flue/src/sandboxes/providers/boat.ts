import { randomUUID } from "node:crypto";
import { BoatApi, Configuration, ResponseError, followCommand } from "@boatdev/sdk";
import type { CommandResponse, SandboxesRequest, Sandbox } from "@boatdev/sdk";
import type { ImageRecipe } from "../images/recipe";
import { boatSize, findBoatImage, makeImage } from "./boat-images";
import {
  CommandExitError,
  CommandTimeoutError,
  type BackgroundCommand,
  type CommandResult,
  type FileData,
  type Machine,
  type MachineInfo,
  type MachineKind,
  type Provider,
  type RunOptions,
} from "./types";

// Machines on Boat (https://docs.boat.dev). A stopped one keeps its disk
// and nothing else: its programs and /tmp are gone after a resume, more
// often than not.
//
// A new machine is a fork of an image, itself a stopped machine
// (boat-images.ts); one that is missing is built when it is first needed.

const HOME = "/home/user";
const RUN_MS = 60_000;
/** A command that may take longer is started and followed: one request does not stay open that long. */
const ONE_REQUEST_MS = 60_000;
const START_MS = 3 * 60_000;
/** Bigger files go through a signed address rather than the API. */
const INLINE_BYTES = 1_000_000;
const WRITES_AT_ONCE = 8;

// Labels of our own, never handed out with a machine's others.
/** On every machine but the images: "desktop" or "app". */
export const KIND_LABEL = "casuro-machine";
/** "yes" on the disposable ones besides. */
export const DISPOSABLE_LABEL = "casuro-disposable";
/** "yes" on a machine that may go once it has been stopped for a while (pausedForMs). */
export const MAY_GO_LABEL = "casuro-may-go";
const OURS: ReadonlySet<string> = new Set([KIND_LABEL, DISPOSABLE_LABEL, MAY_GO_LABEL]);

export class BoatError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterMs: number | null,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = "BoatError";
  }
}

let client: { key: string; api: BoatApi } | undefined;
function api(): BoatApi {
  const key = process.env.BOAT_API_KEY?.trim();
  if (!key) throw new Error("BOAT_API_KEY is not set");
  if (client?.key !== key) {
    // The global fetch, looked up at each call, so that a test can stand in for it.
    const fetchApi = ((...args: Parameters<typeof fetch>) => fetch(...args)) as typeof fetch;
    client = { key, api: new BoatApi(new Configuration({ basePath: process.env.BOAT_BASE_URL?.trim() || "https://boat.dev/api/v1", accessToken: key, fetchApi })) };
  }
  return client.api;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** What the server's owner can do something about, in words for them. */
const PLAIN: Record<string, string> = {
  api_key_action_forbidden: "This Boat key may not do that. Make one with the preset ci at boat.dev > API Keys, and put it in BOAT_API_KEY.",
  subscription_required: "Your Boat account has no plan or trial yet. Start one at boat.dev > Billing.",
};

/** Boat's refusal, with its code. */
async function refusal(error: unknown): Promise<unknown> {
  if (!(error instanceof ResponseError)) return error;
  const { response } = error;
  const body = (await response.json().catch(() => ({}))) as {
    code?: string;
    message?: string;
    retryAfterSeconds?: number;
    error?: { code?: string; message?: string; details?: { retryable?: boolean; retryAfter?: number } };
  };
  const code = body.code ?? body.error?.code ?? `http_${response.status}`;
  const seconds = Number(response.headers.get("retry-after")) || body.retryAfterSeconds || body.error?.details?.retryAfter;
  return new BoatError(
    response.status,
    code,
    PLAIN[code] ?? `Boat: ${body.message ?? body.error?.message ?? "refused"} (${code})`,
    seconds ? seconds * 1000 : null,
    body.error?.details?.retryable === true || code === "sandbox_starting" || code === "sandbox_restoring"
  );
}

/** One call, made again for up to a minute, only while Boat says that nothing was done. */
async function ask<T>(call: () => Promise<T>, again: (error: BoatError) => boolean = (e) => e.retryable): Promise<T> {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      return await call();
    } catch (caught) {
      const error = await refusal(caught);
      if (!(error instanceof BoatError) || !again(error)) throw error;
      const wait = error.retryAfterMs ?? 2_000;
      if (Date.now() + wait > until) throw error;
      await sleep(wait);
    }
  }
}

const isCode = (error: unknown, ...codes: string[]) => error instanceof BoatError && codes.includes(error.code);
const isMissing = (error: unknown) => error instanceof BoatError && error.status === 404;
/** Out of reach for good: deleted, its disk expired, or made with another key, which alone may resume it. */
const isGone = (error: unknown) => isMissing(error) || isCode(error, "snapshot_data_expired", "api_key_action_forbidden");
const canStart = (error: BoatError) => error.status === 503 || error.retryable || error.code === "sandbox_stopping";

const STATES: Record<string, MachineInfo["state"]> = {
  ready: "running",
  idle: "running",
  running: "running",
  archiving: "paused",
  archived: "paused",
  error: "failed",
};
const stateOf = (sandbox: Sandbox) => STATES[sandbox.state] ?? "starting";
const kindOf = (sandbox: Sandbox): MachineKind => (sandbox.labels?.[KIND_LABEL] === "app" ? "app" : "desktop");
const infoOf = (sandbox: Sandbox): MachineInfo => ({
  sandboxId: sandbox.id,
  state: stateOf(sandbox),
  labels: Object.fromEntries(Object.entries(sandbox.labels ?? {}).filter(([key]) => !OURS.has(key))),
});

/** Null when there is no such machine, or its disk is gone. */
async function look(sandboxId: string): Promise<Sandbox | null> {
  try {
    const { sandbox } = await ask(() => api().get({ sandboxId }));
    if (sandbox.dataExpiredAt) {
      console.warn(`[boat] ${sandboxId} was stopped for so long that Boat deleted its disk, files and all: what needs it gets a new machine`);
      return null;
    }
    return sandbox.state === "cancelled" ? null : sandbox;
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
}

async function untilUp(sandboxId: string): Promise<void> {
  const began = Date.now();
  for (;;) {
    const sandbox = await look(sandboxId);
    if (!sandbox) throw new Error("Boat: the machine went away");
    if (stateOf(sandbox) === "running") return;
    // One that had failed before still says so for a moment after its resume.
    if (sandbox.state === "error" && Date.now() - began > 10_000) throw new Error(`Boat: the machine failed${sandbox.error ? `: ${sandbox.error}` : ""}`);
    if (Date.now() - began > START_MS) throw new Error(`Boat: the machine took too long to start`);
    await sleep(1_000);
  }
}

// ---- commands ----

const absolute = (path: string) => (path.startsWith("/") ? path : `${HOME}/${path}`);
const inFolder = (command: string, cwd?: string) => (cwd ? `cd ${quote(absolute(cwd))} || exit 1\n${command}` : command);

async function launch(sandboxId: string, command: string, options: RunOptions): Promise<number> {
  const started = await ask(() =>
    api().command({ sandboxId, command: inFolder(command, options.cwd), detached: true, env: options.envs, user: options.user })
  );
  if (!("processId" in started)) throw new Error("Boat did not start the command in the background");
  return started.processId;
}

const stopCommand = async (sandboxId: string, processId: number) =>
  void (await api().stopCommand({ sandboxId, processId }).catch(() => undefined));

/** Starts a command and stays with it to its end. */
async function follow(sandboxId: string, command: string, options: RunOptions, ms: number): Promise<CommandResult> {
  const processId = await launch(sandboxId, command, options);
  const stop = new AbortController();
  let late = false;
  const giveUp = () => {
    late = true;
    stop.abort();
  };
  const timer = ms > 0 ? setTimeout(giveUp, ms) : undefined;
  let stdout = "";
  let stderr = "";
  try {
    for await (const frame of followCommand(api(), sandboxId, processId, { signal: stop.signal })) {
      const text = String(frame.data ?? "");
      if (frame.type === "stdout") {
        stdout += text;
        options.onStdout?.(text);
      } else if (frame.type === "stderr") {
        stderr += text;
        options.onStderr?.(text);
      } else if (frame.type === "exit") {
        return { exitCode: typeof frame.exitCode === "number" ? frame.exitCode : 137, stdout, stderr };
      } else if (frame.type === "error") {
        throw new Error(`Boat: ${String(frame.message)}`);
      }
    }
    if (!late) throw new Error("Boat: the command's output ended before the command did");
  } catch (error) {
    if (!late) throw await refusal(error);
  } finally {
    clearTimeout(timer);
  }
  await stopCommand(sandboxId, processId);
  throw new CommandTimeoutError(ms);
}

async function run(sandboxId: string, command: string, options: RunOptions = {}): Promise<CommandResult> {
  const ms = options.timeoutMs ?? RUN_MS;
  let result: CommandResult;
  if (ms === 0 || ms > ONE_REQUEST_MS || options.onStdout || options.onStderr) {
    result = await follow(sandboxId, command, options, ms);
  } else {
    const answer = (await ask(() =>
      api().command({
        sandboxId,
        command: inFolder(command, options.cwd),
        env: options.envs,
        user: options.user,
        timeoutSeconds: Math.max(1, Math.ceil(ms / 1000)),
      })
    )) as CommandResponse;
    if (answer.timedOut) throw new CommandTimeoutError(ms);
    // Ended by a signal: no exit code.
    result = { exitCode: answer.exitCode ?? 137, stdout: answer.stdout, stderr: answer.stderr };
  }
  if (result.exitCode !== 0) throw new CommandExitError(result);
  return result;
}

async function start(sandboxId: string, command: string, options: RunOptions = {}): Promise<BackgroundCommand> {
  const pid = await launch(sandboxId, command, options);
  const stop = new AbortController();
  if (options.onStdout || options.onStderr) {
    void (async () => {
      for await (const frame of followCommand(api(), sandboxId, pid, { signal: stop.signal })) {
        if (frame.type === "stdout") options.onStdout?.(String(frame.data));
        else if (frame.type === "stderr") options.onStderr?.(String(frame.data));
      }
    })().catch(() => undefined);
  }
  return {
    pid,
    async kill() {
      stop.abort();
      await stopCommand(sandboxId, pid);
    },
  };
}

// ---- files ----

/** The files API takes no other place; a file elsewhere goes by /tmp and the shell. */
const inReach = (path: string) => /^\/(home\/user|tmp)\//.test(path) && !path.split("/").includes("..");
const stepping = () => `/tmp/.mates-${randomUUID()}`;

async function bytesOf(data: FileData): Promise<Uint8Array> {
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
}

async function write(sandboxId: string, to: string, data: FileData): Promise<void> {
  const path = absolute(to);
  if (!inReach(path)) {
    const step = stepping();
    await write(sandboxId, step, data);
    await run(sandboxId, `mkdir -p "$(dirname ${quote(path)})" && cat ${step} > ${quote(path)}; R=$?; rm -f ${step}; exit $R`);
    return;
  }
  const bytes = await bytesOf(data);
  if (bytes.byteLength <= INLINE_BYTES) {
    const content = Buffer.from(bytes).toString("base64");
    await ask(() => api().writeFile({ sandboxId, path, content, encoding: "base64" }));
    return;
  }
  const { url, method } = await ask(() => api().createUploadUrl({ sandboxId, path }));
  const sent = await fetch(url, { method, body: bytes as BodyInit });
  if (!sent.ok) throw new Error(`Boat: ${path} could not be written (HTTP ${sent.status})`);
}

async function read(sandboxId: string, from: string): Promise<Uint8Array> {
  const path = absolute(from);
  if (!inReach(path)) {
    const step = stepping();
    await run(sandboxId, `cat ${quote(path)} > ${step}`);
    try {
      return await read(sandboxId, step);
    } finally {
      await run(sandboxId, `rm -f ${step}`).catch(() => undefined);
    }
  }
  try {
    const { content } = await ask(() => api().readFile({ sandboxId, path, encoding: "base64" }));
    return new Uint8Array(Buffer.from(content, "base64"));
  } catch (error) {
    if (!isCode(error, "file_too_large")) throw error;
  }
  const { url } = await ask(() => api().createDownloadUrl({ sandboxId, path }));
  const got = await fetch(url);
  if (!got.ok) throw new Error(`Boat: ${path} could not be read (HTTP ${got.status})`);
  return new Uint8Array(await got.arrayBuffer());
}

// ---- a machine ----

function machine(sandboxId: string, kind: MachineKind): Machine {
  const sh = async (command: string) => (await run(sandboxId, command)).stdout;
  function readFile(path: string): Promise<string>;
  function readFile(path: string, options: { format: "bytes" }): Promise<Uint8Array>;
  async function readFile(path: string, options?: { format: "bytes" }): Promise<string | Uint8Array> {
    const bytes = await read(sandboxId, path);
    return options ? bytes : new TextDecoder().decode(bytes);
  }
  return {
    sandboxId,
    commands: {
      run: (command, options) => run(sandboxId, command, options),
      start: (command, options) => start(sandboxId, command, options),
    },
    files: {
      read: readFile,
      async write(to: string | { path: string; data: FileData }[], data?: FileData) {
        const files = typeof to === "string" ? [{ path: to, data: data ?? "" }] : [...to];
        const worker = async () => {
          for (let file = files.shift(); file; file = files.shift()) await write(sandboxId, file.path, file.data);
        };
        await Promise.all(Array.from({ length: Math.min(WRITES_AT_ONCE, files.length) }, worker));
      },
      exists: async (path) => (await sh(`if [ -e ${quote(absolute(path))} ]; then echo yes; fi`)).trim() === "yes",
      async info(path) {
        const at = quote(absolute(path));
        const [type, link] = (await sh(`stat -L -c %F ${at} && if [ -L ${at} ]; then echo link; fi`)).trim().split("\n");
        return { type: type === "directory" ? "dir" : "file", isSymlink: link === "link" };
      },
      list: async (path) =>
        (await sh(`find ${quote(absolute(path))}/ -mindepth 1 -maxdepth 1 -printf '%f\\n'`)).split("\n").filter(Boolean).sort(),
      makeDir: async (path) => void (await sh(`mkdir -p ${quote(absolute(path))}`)),
      remove: async (path) => void (await sh(`rm -r ${quote(absolute(path))}`)),
    },
    async expose(port) {
      // A mate's screen asks for a password of its own and is opened by a
      // page, which can send no header; an app's port asks for the token.
      const { url } = await ask(() => api().hostPort({ sandboxId, port, _public: kind === "desktop" }));
      if (!url) throw new Error(`Boat: port ${port} got no address`);
      const at = new URL(url);
      const token = at.searchParams.get("_token");
      const headers: Record<string, string> = token ? { cookie: `_port_auth=${token}` } : {};
      return { origin: at.origin, headers };
    },
    async isRunning() {
      const sandbox = await look(sandboxId);
      return sandbox !== null && stateOf(sandbox) === "running";
    },
    setTimeout: async (ms) => void (await ask(() => api().update({ sandboxId, ttlSeconds: Math.ceil(ms / 1000) }))),
    // Everything written first, so that no database or browser profile is half there.
    pause: async () => void (await ask(() => api().stop({ sandboxId, exact: true }))),
    kill: async () => void (await boat.kill(sandboxId)),
  };
}

async function listed(labels: Record<string, string>, only: Pick<SandboxesRequest, "state" | "stoppedBefore"> = {}): Promise<Sandbox[]> {
  const wanted = Object.entries(labels);
  const found: Sandbox[] = [];
  let cursor: string | undefined;
  do {
    const page = await ask(() => api().sandboxes({ ...only, limit: 100, cursor, label: wanted.map((pair) => pair.join("=")) }));
    found.push(...page.sandboxes);
    cursor = page.pageInfo?.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return found.filter((sandbox) => wanted.every(([key, value]) => sandbox.labels?.[key] === value));
}

// ---- images ----

/** The images being looked up or built: whoever needs the same one meanwhile waits for it. */
const underWay = new Map<string, Promise<string>>();

/** The machine a recipe's image is, built when there is none or its disk is gone. */
function image(recipe: ImageRecipe): Promise<string> {
  let making = underWay.get(recipe.name);
  if (!making) {
    making = (async () => {
      const found = await findBoatImage(recipe.name);
      if (found) return found.id;
      console.log(`[boat] there is no ${recipe.name} yet: building it, which takes a few minutes once`);
      return (await makeImage(recipe)).build;
    })().finally(() => underWay.delete(recipe.name));
    underWay.set(recipe.name, making);
  }
  return making;
}

// ---- disposable machines ----

/**
 * Boat stops a machine at its deadline and never deletes one (a copy cannot
 * be told to), so the disposable ones that ended that way are deleted here:
 * a little after each one's deadline, and when a server first uses Boat, for
 * those an earlier one left behind.
 */
async function sweepDisposable(): Promise<void> {
  for (const sandbox of await listed({ [DISPOSABLE_LABEL]: "yes" })) {
    if (stateOf(sandbox) === "paused" || stateOf(sandbox) === "failed") await boat.kill(sandbox.id);
  }
}
const said = (what: string) => (error: unknown) => console.error(`[boat] ${what}:`, error instanceof Error ? error.message : error);
const sweep = () => void sweepDisposable().catch(said("a disposable machine past its deadline was not deleted"));

const DAY_MS = 24 * 60 * 60 * 1000;
let sweeping = false;
/** For as long as this server runs, from its first use of Boat on. */
function keepSweeping(): void {
  if (sweeping) return;
  sweeping = true;
  sweep();
  setInterval(sweep, DAY_MS).unref();
}

// ---- the 14 days ----
//
// Boat keeps the disk of a stopped machine for at least 14 days and may
// delete it after (https://docs.boat.dev/snapshots/stop). Every stop starts
// the days again, so each machine that is to stay is started for two minutes
// before they are over.
//
// Its deadline ends it, not a stop from here: whoever begins to use it
// meanwhile sets a deadline of their own (connect), and Boat leaves the
// deadline of a machine that is up as it is when a renewal comes too late.
// So neither can cut the other short, on one server or on several.

const RENEW_AFTER_MS = 10 * DAY_MS;
const RENEW_UP_S = 2 * 60;
/** Between two starts. The one before has stopped by then, and most of the starts Boat allows in an hour are left for people. */
const RENEW_GAP_MS = 5 * 60_000;
/** In a day, of the 75 starts a trial has. The rest have days left, and the oldest go first. */
const RENEW_A_DAY = 40;

/** The stopped machines that are to stay and have been stopped for long enough, the oldest first. */
async function due(): Promise<Sandbox[]> {
  const { RECIPES } = await import("../images/recipe");
  const stoppedBefore = new Date(Date.now() - RENEW_AFTER_MS);
  const found: Sandbox[] = [];
  for (const kind of Object.keys(RECIPES)) {
    found.push(...(await listed({ [KIND_LABEL]: kind }, { state: "archived", stoppedBefore })));
  }
  for (const { name } of Object.values(RECIPES)) {
    const image = await findBoatImage(name);
    if (image) found.push(image);
  }
  const at = (sandbox: Sandbox) => Number(sandbox.stoppedAt ?? 0);
  return found
    .filter((one) => one.state === "archived" && !one.dataExpiredAt && !one.labels?.[DISPOSABLE_LABEL] && !one.labels?.[MAY_GO_LABEL])
    .filter((one) => one.stoppedAt && at(one) <= Number(stoppedBefore))
    .sort((a, b) => at(a) - at(b));
}

async function renewDue(): Promise<void> {
  const all = await due();
  let renewed = 0;
  for (const { id } of all.slice(0, RENEW_A_DAY)) {
    if (renewed) await sleep(RENEW_GAP_MS);
    try {
      await api().resume({ sandboxId: id, ttlSeconds: RENEW_UP_S });
      renewed += 1;
    } catch (caught) {
      const error = await refusal(caught);
      if (isMissing(error)) continue;
      said(`${id} was not renewed`)(error);
      // Too many starts or machines, no money left, or no machine free: none of the others would start either.
      if (!(error instanceof BoatError) || [402, 429].includes(error.status) || error.status >= 500) break;
    }
  }
  if (all.length) console.log(`[boat] renewed ${renewed} of ${all.length} machines stopped for ten days or more`);
}
let renewing: Promise<void> | undefined;

export const boat: Provider = {
  async create({ kind, timeoutMs, labels, disposable, pausedForMs }) {
    const { RECIPES } = await import("../images/recipe");
    keepSweeping();
    const recipe = RECIPES[kind];
    const copy = async () => {
      const sandboxId = await image(recipe);
      return await ask(
        () =>
          api().fork({
            sandboxId,
            type: boatSize(recipe.cpus, recipe.memoryMb),
            ttlSeconds: Math.ceil(timeoutMs / 1000),
            // Nothing of the account's (keys, logins, repositories) goes onto the machine.
            noEnv: true,
            labels: { ...labels, [KIND_LABEL]: kind, ...(disposable ? { [DISPOSABLE_LABEL]: "yes" } : {}), ...(pausedForMs ? { [MAY_GO_LABEL]: "yes" } : {}) },
          }),
        canStart
      );
    };
    const { sandbox } = await copy().catch((error: unknown) => {
      // The image went away since it was looked up: once more, with a new one.
      if (isGone(error) && !isCode(error, "api_key_action_forbidden")) return copy();
      throw error;
    });
    if (!sandbox) throw new Error("Boat: the new machine was not named");
    try {
      await untilUp(sandbox.id);
    } catch (error) {
      await boat.kill(sandbox.id).catch(() => undefined);
      throw error;
    }
    if (disposable) setTimeout(sweep, timeoutMs + 3 * 60_000).unref();
    return machine(sandbox.id, kind);
  },

  async connect(sandboxId, { timeoutMs }) {
    const ttlSeconds = Math.ceil(timeoutMs / 1000);
    const sandbox = await look(sandboxId);
    if (!sandbox) return null;
    try {
      const state = stateOf(sandbox);
      if (state === "paused" || state === "failed") {
        await ask(() => api().resume({ sandboxId, ttlSeconds }), canStart);
        await untilUp(sandboxId);
      } else {
        await untilUp(sandboxId);
        const { sandbox: now } = await ask(() => api().update({ sandboxId, ttlSeconds }));
        // Its deadline came first.
        if (now && stateOf(now) === "paused") {
          await ask(() => api().resume({ sandboxId, ttlSeconds }), canStart);
          await untilUp(sandboxId);
        }
      }
    } catch (error) {
      if (isGone(error)) return null;
      throw error;
    }
    return machine(sandboxId, kindOf(sandbox));
  },

  async info(sandboxId) {
    const sandbox = await look(sandboxId);
    return sandbox && infoOf(sandbox);
  },

  find: async (labels) => (await listed(labels)).map(infoOf),

  async kill(sandboxId) {
    try {
      await ask(() => api().deleteSandbox({ sandboxId, xAsciiConfirmDelete: sandboxId }));
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  },

  // Not told, so a computer is never replaced for a newer image: it
  // keeps its disk, and browser.ts installs what it lacks.
  image: async () => null,

  // A round still going when the next is asked for is that next one too.
  renew: () => (renewing ??= renewDue().finally(() => (renewing = undefined))),
};
