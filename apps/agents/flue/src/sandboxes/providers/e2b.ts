import {
  ALL_TRAFFIC,
  ApiClient,
  CommandExitError as E2BExitError,
  ConnectionConfig,
  NotFoundError,
  Sandbox,
  TimeoutError,
} from "e2b";
import {
  CommandExitError,
  CommandTimeoutError,
  type FileData,
  type Machine,
  type MachineImage,
  type MachineInfo,
  type MachineKind,
  type Provider,
} from "./types";

// Machines on E2B (https://e2b.dev/docs). A paused one keeps its memory too:
// a mate's browser and an app's server are still running after a resume.

const RUN_MS = 60_000;
const RESOLUTION: [number, number] = [1280, 800];

/** The variable naming each kind's template (e2b-images.ts builds them). */
const TEMPLATES: Record<MachineKind, string> = { desktop: "E2B_DESKTOP_TEMPLATE", app: "E2B_APP_TEMPLATE" };

function template(kind: MachineKind): string {
  const env = TEMPLATES[kind];
  const name = process.env[env]?.trim();
  if (!name) throw new Error(`${env} is not configured: set it to the template built by apps/agents/flue/scripts/build-images.ts`);
  return name;
}

/** A template as E2B lists it. */
export interface ListedTemplate {
  templateID: string;
  buildID: string;
  names?: string[];
}

/**
 * The template `configured` names - its id, its alias, or "team/alias",
 * with or without a ":tag" - among the team's, with its last successful
 * build: what a machine created now is made from.
 */
export function resolveTemplate(configured: string, templates: readonly ListedTemplate[]): MachineImage | null {
  const name = configured.replace(/:[^/]*$/, "");
  const hit = templates.find(
    (t) => t.templateID === name || (t.names ?? []).some((n) => n === name || n.endsWith(`/${name}`))
  );
  return hit ? { image: hit.templateID, build: hit.buildID } : null;
}

/**
 * Limit how long E2B keeps a sandbox once it is paused; without a limit it
 * is kept for ever. A request of our own: the pinned SDK (2.50) has no
 * method for it (setPausedRetention came with 2.67). Never throws: a
 * sandbox without the limit is still killed with what it belongs to, and
 * resuming it sets the limit again.
 */
async function limitPausedRetention(sandboxId: string, ms: number): Promise<void> {
  try {
    const domain = process.env.E2B_DOMAIN?.trim() || "e2b.app";
    const res = await fetch(`https://api.${domain}/sandboxes/${encodeURIComponent(sandboxId)}/paused-retention`, {
      method: "PUT",
      headers: { "X-API-KEY": process.env.E2B_API_KEY ?? "", "Content-Type": "application/json" },
      body: JSON.stringify({ pausedRetentionSeconds: ms / 1000 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`E2B answered ${res.status}`);
  } catch (error) {
    console.warn(`[e2b] sandbox ${sandboxId} has no limit on how long it stays paused:`, error instanceof Error ? error.message : error);
  }
}

// How long a connect may take before it counts as hung. A resume restores
// a 4 GB memory snapshot in a few seconds; a minute is something stuck.
const CONNECT_HANG_MS = 60_000;

function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hang = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  return Promise.race([promise, hang]).finally(() => clearTimeout(timer));
}

/** E2B takes a string, an ArrayBuffer or a Blob. */
const sendable = (data: FileData): string | ArrayBuffer | Blob =>
  data instanceof Uint8Array ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer) : data;

function machine(sandbox: Sandbox): Machine {
  function read(path: string): Promise<string>;
  function read(path: string, options: { format: "bytes" }): Promise<Uint8Array>;
  function read(path: string, options?: { format: "bytes" }): Promise<string | Uint8Array> {
    return options ? sandbox.files.read(path, options) : sandbox.files.read(path);
  }
  return {
    sandboxId: sandbox.sandboxId,
    commands: {
      async run(command, options = {}) {
        try {
          const { exitCode, stdout, stderr } = await sandbox.commands.run(command, options);
          return { exitCode, stdout, stderr };
        } catch (error) {
          if (error instanceof E2BExitError) throw new CommandExitError(error);
          if (error instanceof TimeoutError) throw new CommandTimeoutError(options.timeoutMs ?? RUN_MS);
          throw error;
        }
      },
      async start(command, options = {}) {
        const handle = await sandbox.commands.run(command, { ...options, background: true, timeoutMs: 0 });
        // Its end is nobody's to wait for.
        void handle.wait().catch(() => undefined);
        return { pid: handle.pid, kill: async () => void (await handle.kill()) };
      },
    },
    files: {
      read,
      async write(to: string | { path: string; data: FileData }[], data?: FileData) {
        if (typeof to === "string") await sandbox.files.write(to, sendable(data ?? ""));
        else await sandbox.files.write(to.map((file) => ({ path: file.path, data: sendable(file.data) })));
      },
      exists: (path) => sandbox.files.exists(path),
      async info(path) {
        const info = await sandbox.files.getInfo(path);
        return { type: info.type === "dir" ? "dir" : "file", isSymlink: Boolean(info.symlinkTarget) };
      },
      list: async (path) => (await sandbox.files.list(path)).map((entry) => entry.name),
      makeDir: async (path) => void (await sandbox.files.makeDir(path)),
      remove: (path) => sandbox.files.remove(path),
    },
    async expose(port) {
      const token = sandbox.trafficAccessToken;
      const headers: Record<string, string> = token ? { "e2b-traffic-access-token": token } : {};
      return { origin: `https://${sandbox.getHost(port)}`, headers };
    },
    async setHeaderRules(rules) {
      // The update replaces every egress setting, so all outbound traffic stays allowed.
      await sandbox.updateNetwork({
        allowOut: [ALL_TRAFFIC],
        rules: Object.fromEntries(rules.map((rule) => [rule.host, [{ transform: { headers: rule.headers } }]])),
      });
    },
    isRunning: () => sandbox.isRunning(),
    setTimeout: (ms) => sandbox.setTimeout(ms),
    pause: async () => void (await sandbox.pause()),
    kill: async () => void (await sandbox.kill()),
  };
}

export const e2b: Provider = {
  async create({ kind, timeoutMs, labels, disposable, pausedForMs }) {
    const options = {
      timeoutMs,
      metadata: labels,
      lifecycle: disposable ? { onTimeout: "kill" as const } : { onTimeout: "pause" as const, autoResume: false },
    };
    // A desktop comes up with its own display and XFCE; an app's machine
    // answers on its ports only to who carries its traffic token.
    const sandbox: Sandbox =
      kind === "desktop"
        ? await (await import("@e2b/desktop")).Sandbox.create(template(kind), { ...options, resolution: RESOLUTION })
        : await Sandbox.create(template(kind), { ...options, ...(disposable ? {} : { network: { allowPublicTraffic: false } }) });
    if (pausedForMs) await limitPausedRetention(sandbox.sandboxId, pausedForMs);
    return machine(sandbox);
  },

  async connect(id, { timeoutMs, pausedForMs }) {
    // connect() resumes a paused sandbox from its memory snapshot. One that
    // will not come back that way (a snapshot that hangs or fails to
    // restore) is booted from its disk instead: the processes are gone, but
    // the files are there. A killed sandbox fails both.
    for (const onResume of ["restore", "reboot"] as const) {
      const sandbox = await within(
        CONNECT_HANG_MS,
        Sandbox.connect(id, { timeoutMs, ...(onResume === "reboot" ? { onResume } : {}) })
      ).catch(() => null);
      if (sandbox && (await sandbox.isRunning().catch(() => false))) {
        if (onResume === "reboot") console.log(`[e2b] ${id} was booted again from its disk`);
        if (pausedForMs) await limitPausedRetention(id, pausedForMs);
        return machine(sandbox);
      }
    }
    return null;
  },

  async info(id) {
    try {
      const info = await Sandbox.getInfo(id);
      return { sandboxId: info.sandboxId, state: info.state, labels: info.metadata, image: info.templateId };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  },

  async find(labels) {
    const found: MachineInfo[] = [];
    const pages = Sandbox.list({ query: { metadata: labels, state: ["running", "paused"] } });
    while (pages.hasNext) {
      for (const info of await pages.nextItems()) {
        found.push({ sandboxId: info.sandboxId, state: info.state, labels: info.metadata, image: info.templateId });
      }
    }
    return found;
  },

  kill: (id) => Sandbox.kill(id),

  async image(kind) {
    const configured = template(kind);
    const { data } = await new ApiClient(new ConnectionConfig()).api.GET("/templates", {});
    return data ? resolveTemplate(configured, data) : null;
  },
};
