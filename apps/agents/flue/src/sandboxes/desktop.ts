import { chosenProvider, machines, splitId, type Machine, type MachineImage, type MachineInfo } from "./providers";

// The mates' computer: a machine with a Linux desktop, at one of the
// providers in providers/. One per workspace key (a person in an
// organization), shared by all their mates: one disk, and logins shared
// through the browsers' cookie jar. Each mate gets its own view on it - a
// display, a browser window, a stream - which sandboxes/browser.ts brings
// up; nothing here streams.
//
// Lifetime: while a mate is active the machine's deadline is pushed out
// every minute; after IDLE_PAUSE_MS without activity it is PAUSED (every
// file and login kept), and the next use resumes it. Whether its programs
// are still running then is the provider's affair: a view is checked
// before every use and brought up again when it is not there. Activity is
// reported here by the Flue adapter (file and shell tools) and by the
// browser tools. A desktop whose deadline passes with nobody to pause it
// (the Flue host down or restarting) is paused by the provider, so it
// resumes the same way.

export const DESKTOP_TTL_MS = 15 * 60 * 1000;
const IDLE_PAUSE_MS = 20 * 60 * 1000;
const SWEEP_MS = 60 * 1000;

// The label naming the build of its image a desktop was made from, and its
// value when that build could not be looked up.
const BUILD_LABEL = "casuroDesktopBuild";
const UNKNOWN_BUILD = "unknown";

/**
 * Why a remembered desktop is not what a new one would be: another image
 * ("image"), or this image before its last build ("build", which includes a
 * desktop created before desktops were labelled). Only a positive
 * difference counts, so a lookup that failed or an answer that lacks a
 * field keeps the computer: null.
 */
export function desktopDrift(
  desktop: Pick<MachineInfo, "image" | "labels"> | null | undefined,
  expected: MachineImage | null | undefined
): "image" | "build" | null {
  if (!desktop?.image || !expected) return null;
  if (desktop.image !== expected.image) return "image";
  const build = desktop.labels[BUILD_LABEL];
  if (build === UNKNOWN_BUILD || build === expected.build) return null;
  return "build";
}

// How long a looked-up image is trusted: a rebuild reaches resumed desktops
// within this long.
const IMAGE_TTL_MS = 5 * 60 * 1000;
const LOOKUP_MS = 10 * 1000;

// The image a desktop created now gets, where `existing` is when one is
// given, else at the chosen provider; looked up again when older than
// `maxAgeMs`; null when that cannot be told (and not remembered, so the
// next connect asks again).
async function currentImage(existing?: string, maxAgeMs = IMAGE_TTL_MS): Promise<MachineImage | null> {
  const at = existing ? splitId(existing).provider : (chosenProvider()?.id ?? "");
  const cached = registry.images?.get(at);
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.value;
  const value = await within(LOOKUP_MS, machines.image("desktop", existing)).catch(() => null);
  if (value) (registry.images ??= new Map()).set(at, { at: Date.now(), value });
  return value;
}

interface Registry {
  // Workspace key -> sandbox id, so a re-initialized conversation (dev
  // reload, redeploy) reconnects instead of starting a second desktop.
  ids: Map<string, string>;
  // Live handles by workspace key, for the browser tools (which need the
  // machine itself, not Flue's file/exec view of it).
  live: Map<string, Machine>;
  // Desktops this process paused for idleness; resumed on next use.
  paused: Set<string>;
  lastActivity: Map<string, number>;
  lastExtend: Map<string, number>;
  onPaused: Map<string, () => void>;
  // Work done on every live, non-idle desktop at each sweep, by name (a
  // dev reload replaces its own entry rather than adding a second).
  hooks?: Map<string, DesktopHook>;
  // Work done on a desktop just before this process pauses it, the same way.
  pauseHooks?: Map<string, DesktopHook>;
  // What a desktop created now is made from (currentImage), by provider, when last looked up.
  images?: Map<string, { at: number; value: MachineImage }>;
  sweeper?: ReturnType<typeof setInterval>;
}

// Kept on globalThis to survive the module re-evaluation of a dev reload.
const registry: Registry = ((globalThis as { __casuroDesktops?: Registry }).__casuroDesktops ??= {
  ids: new Map(),
  live: new Map(),
  paused: new Set(),
  lastActivity: new Map(),
  lastExtend: new Map(),
  onPaused: new Map(),
});

type DesktopHook = (sandbox: Machine, key: string) => Promise<void>;

export interface ConnectDesktopOptions {
  // The sandbox id Casuro remembers for this workspace (consulted after
  // this process's own memory).
  hint?: string | null;
  // Skip reconnecting: the previous sandbox is known dead.
  fresh?: boolean;
  // Called once the desktop is up.
  onReady?: (sandbox: Machine, created: boolean) => void;
  // Called when this process pauses the desktop for idleness.
  onPaused?: () => void;
}

/**
 * This workspace's desktop: the one it has, resumed when it is paused, and
 * only when that one is gone for good a new one. A remembered desktop made
 * from another image than a new one would be is deleted instead of resumed
 * (retire), and a new one takes its place.
 */
export async function connectDesktop(key: string, options: ConnectDesktopOptions): Promise<Machine> {
  if (options.onPaused) registry.onPaused.set(key, options.onPaused);
  const existing = options.fresh ? undefined : (registry.ids.get(key) ?? options.hint ?? undefined);
  const [info, image] = existing
    ? await Promise.all([within(LOOKUP_MS, machines.info(existing)).catch(() => null), currentImage(existing)])
    : [null, null];
  const drift = desktopDrift(info, image);
  if (existing && info && image && drift) {
    const from = drift === "image" ? info.image : `${image.image} build ${info.labels[BUILD_LABEL] ?? "(unlabelled)"}`;
    const expected = drift === "image" ? image.image : `${image.image} build ${image.build}`;
    console.log(`[desktop] ${new Date().toISOString()} ${key} sandbox ${existing} is from ${from}, expected ${expected}: recreating`);
    await retire(key, existing, drift);
  } else if (existing) {
    const sandbox = await machines.connect(existing, { timeoutMs: DESKTOP_TTL_MS });
    if (sandbox) {
      console.log(`[desktop] ${new Date().toISOString()} ${key} connected to ${sandbox.sandboxId}`);
      adopt(key, sandbox);
      options.onReady?.(sandbox, false);
      return sandbox;
    }
  }
  // Looked up afresh: a label from before a rebuild would replace this
  // desktop again once the rebuild is seen.
  const built = await currentImage(undefined, 0);
  const sandbox = await machines.create({
    kind: "desktop",
    timeoutMs: DESKTOP_TTL_MS,
    // The build this desktop is made from, for desktopDrift after the next
    // rebuild. One whose build was not known is never replaced for it.
    labels: { [BUILD_LABEL]: built?.build ?? UNKNOWN_BUILD },
  });
  console.log(
    `[desktop] ${new Date().toISOString()} ${key} created ${sandbox.sandboxId}${existing ? ` (${existing} is ${drift ? "replaced" : "gone"})` : ""}`
  );
  adopt(key, sandbox);
  options.onReady?.(sandbox, true);
  return sandbox;
}

// A promise that rejects if `promise` has not settled within `ms`.
function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hang = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  return Promise.race([promise, hang]).finally(() => clearTimeout(timer));
}

// Delete a desktop that is being replaced (desktopDrift). One from an earlier
// build of this image is resumed first and its pause hooks run, so its
// profiles are backed up and the new desktop restores them; one from
// another image (E2B's stock desktop, which workspaces older than our
// template still had) holds no profile we restore, so it is deleted as it is.
async function retire(key: string, id: string, drift: "image" | "build"): Promise<void> {
  if (drift === "build") {
    const old = await machines.connect(id, { timeoutMs: DESKTOP_TTL_MS }).catch(() => null);
    if (old) {
      for (const hook of registry.pauseHooks?.values() ?? []) {
        await within(PAUSE_HOOK_MS, hook(old, key)).catch(() => undefined);
      }
    }
  }
  registry.live.delete(key);
  const killed = await within(LOOKUP_MS, machines.kill(id)).catch(() => false);
  if (!killed) console.error(`[desktop] ${new Date().toISOString()} ${key} could not delete ${id}: it stays at its provider until deleted by hand`);
}

function adopt(key: string, sandbox: Machine): void {
  registry.ids.set(key, sandbox.sandboxId);
  registry.live.set(key, sandbox);
  registry.paused.delete(key);
  registry.lastActivity.set(key, Date.now());
  registry.lastExtend.set(key, Date.now());
  ensureSweeper();
}

/** The live desktop for a workspace, resuming it if this process paused it. */
export async function liveDesktop(
  key: string,
  options: Pick<ConnectDesktopOptions, "onReady" | "hint"> = {}
): Promise<Machine> {
  const current = registry.live.get(key);
  if (current && !registry.paused.has(key)) return current;
  return connectDesktop(key, { hint: registry.ids.get(key) ?? options.hint, onReady: options.onReady });
}

/** The live desktop if this process holds one and has not paused it. */
export function peekDesktop(key: string): Machine | undefined {
  return registry.paused.has(key) ? undefined : registry.live.get(key);
}

export function noteActivity(key: string): void {
  registry.lastActivity.set(key, Date.now());
}

/**
 * Run `hook` on every live desktop at each sweep, unless the sweep is
 * pausing it (browser.ts stops idle views' Chrome this way).
 */
export function onDesktopSweep(name: string, hook: DesktopHook): void {
  (registry.hooks ??= new Map()).set(name, hook);
}

/**
 * Run `hook` on a desktop just before this process pauses it (browser.ts
 * backs up the Chrome profiles this way), bounded by PAUSE_HOOK_MS.
 */
export function onDesktopPause(name: string, hook: DesktopHook): void {
  (registry.pauseHooks ??= new Map()).set(name, hook);
}

// A pause hook that takes longer than this is left behind: the pause matters
// more than what the hook was doing.
const PAUSE_HOOK_MS = 90 * 1000;

// Once a minute: push out the deadline of every desktop that saw activity
// recently, pause the ones that went idle, and run the sweep hooks on the
// rest.
function ensureSweeper(): void {
  if (registry.sweeper) return;
  registry.sweeper = setInterval(() => void sweep(), SWEEP_MS);
  registry.sweeper.unref?.();
}

async function sweep(): Promise<void> {
  const now = Date.now();
  for (const [key, sandbox] of registry.live) {
    if (registry.paused.has(key)) continue;
    const idle = now - (registry.lastActivity.get(key) ?? 0);
    if (idle >= IDLE_PAUSE_MS) {
      await pauseDesktop(key, sandbox);
      continue;
    }
    if (now - (registry.lastExtend.get(key) ?? 0) >= SWEEP_MS) {
      registry.lastExtend.set(key, now);
      await sandbox.setTimeout(DESKTOP_TTL_MS).catch(() => undefined);
    }
    // Not awaited: a hook on a slow desktop must not hold up the others'
    // deadlines (each hook keeps itself from running twice at once).
    for (const hook of registry.hooks?.values() ?? []) void hook(sandbox, key).catch(() => undefined);
  }
}

async function pauseDesktop(key: string, sandbox: Machine, hooks = true): Promise<void> {
  registry.paused.add(key);
  if (hooks) {
    for (const hook of registry.pauseHooks?.values() ?? []) {
      await within(PAUSE_HOOK_MS, hook(sandbox, key)).catch(() => undefined);
    }
  }
  try {
    await sandbox.pause();
  } catch {
    // Already paused, or gone: either way the next use goes through connect().
  }
  registry.onPaused.get(key)?.();
}

/**
 * Pause one workspace's desktop now, because its mate said it is done.
 * The live handle is this process's; after a restart the desktop is still
 * running but unknown here, so the remembered id (this process's,
 * or Casuro's) is connected to and paused the same way. Returns whether a
 * desktop was paused, so the tool does not claim one asleep that is not.
 */
export async function pauseWorkspace(key: string, hint?: string | null): Promise<boolean> {
  if (registry.paused.has(key)) return false;
  let sandbox = registry.live.get(key);
  if (!sandbox) {
    const id = registry.ids.get(key) ?? hint ?? undefined;
    if (!id) return false;
    const connected = await machines.connect(id, { timeoutMs: DESKTOP_TTL_MS }).catch(() => null);
    if (!connected || !(await connected.isRunning().catch(() => false))) return false;
    sandbox = connected;
    adopt(key, sandbox);
  }
  await pauseDesktop(key, sandbox);
  return true;
}

/**
 * Delete a workspace's desktop for good, because its owner was removed. Known
 * by this process, or after a restart by the id Casuro kept. Safe to repeat;
 * throws when the provider did not delete it, so the platform asks again.
 */
export async function deleteDesktop(key: string, hint?: string | null): Promise<void> {
  const ids = new Set([hint, registry.ids.get(key), registry.live.get(key)?.sandboxId].filter((id): id is string => Boolean(id)));
  registry.live.delete(key);
  for (const id of ids) {
    // False when it is not there any more, which is as good.
    if (await machines.kill(id)) console.log(`[desktop] ${new Date().toISOString()} ${key} deleted ${id}: its owner was removed`);
  }
  for (const held of [registry.ids, registry.paused, registry.lastActivity, registry.lastExtend, registry.onPaused]) held.delete(key);
}

/**
 * Pause every live desktop (on shutdown, so a deploy does not kill them).
 * Without the pause hooks: a deploy gives the process seconds, not the
 * minute a profile backup can take, and a desktop left running is paused
 * by its provider at its deadline anyway.
 */
export async function pauseAllDesktops(): Promise<void> {
  await Promise.all(
    [...registry.live].map(([key, sandbox]) =>
      registry.paused.has(key) ? undefined : pauseDesktop(key, sandbox, false)
    )
  );
}

if (!(globalThis as { __casuroDesktopShutdown?: boolean }).__casuroDesktopShutdown) {
  (globalThis as { __casuroDesktopShutdown?: boolean }).__casuroDesktopShutdown = true;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void pauseAllDesktops().finally(() => process.exit(0));
    });
  }
}
