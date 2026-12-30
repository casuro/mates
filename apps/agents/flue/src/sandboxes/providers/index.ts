import type { ConnectMachine, CreateMachine, Machine, MachineImage, MachineInfo, MachineKind, Provider, ProviderEntry } from "./types";

export * from "./types";

/** The providers, the preferred one first. */
export const PROVIDERS: ProviderEntry[] = [
  {
    id: "boat",
    name: "Boat",
    key: "BOAT_API_KEY",
    load: async () => (await import("./boat")).boat,
    images: async () => (await import("./boat-images")).makeImage,
  },
  {
    id: "e2b",
    name: "E2B",
    key: "E2B_API_KEY",
    load: async () => (await import("./e2b")).e2b,
    images: async () => (await import("./e2b-images")).makeImage,
  },
];

/** Whose a remembered id without a provider in it is: they are from before there was a choice. */
const BEFORE_THE_CHOICE = "e2b";

const isOn = (entry: ProviderEntry) => Boolean(process.env[entry.key]?.trim());

/** The provider new machines are made at: SANDBOX_PROVIDER, else the first in the list with its key set. Null when there is none. */
export function chosenProvider(): ProviderEntry | null {
  const wanted = process.env.SANDBOX_PROVIDER?.trim();
  if (!wanted) return PROVIDERS.find(isOn) ?? null;
  const entry = PROVIDERS.find((one) => one.id === wanted);
  if (!entry) throw new Error(`SANDBOX_PROVIDER is "${wanted}"; it can be ${PROVIDERS.map((one) => one.id).join(" or ")}`);
  if (!isOn(entry)) throw new Error(`SANDBOX_PROVIDER is "${wanted}", but ${entry.key} is not set`);
  return entry;
}

export const NO_PROVIDER = `Cloud computers are off on this server: set ${PROVIDERS.map((one) => one.key).join(" or ")}.`;

function chosen(): ProviderEntry {
  const entry = chosenProvider();
  if (!entry) throw new Error(NO_PROVIDER);
  return entry;
}

/** A remembered id in its two parts. */
export function splitId(sandboxId: string): { provider: string; id: string } {
  const at = sandboxId.indexOf(":");
  return at < 0 ? { provider: BEFORE_THE_CHOICE, id: sandboxId } : { provider: sandboxId.slice(0, at), id: sandboxId.slice(at + 1) };
}

/** Where a remembered machine is, or null when its provider is not in the list or has no key here any more. */
async function homeOf(sandboxId: string): Promise<{ entry: ProviderEntry; provider: Provider; id: string } | null> {
  const { provider: name, id } = splitId(sandboxId);
  const entry = PROVIDERS.find((one) => one.id === name);
  return entry && isOn(entry) ? { entry, provider: await entry.load(), id } : null;
}

/**
 * How a machine is remembered: its provider's name and its id, and at the provider from before there was a choice the id
 * alone, as it always was. A server that goes back to an earlier version finds its machines by them.
 */
export function rememberedId(provider: string, id: string): string {
  return provider === BEFORE_THE_CHOICE ? id : `${provider}:${id}`;
}

const named = <T extends { sandboxId: string }>(entry: ProviderEntry, thing: T): T => ({ ...thing, sandboxId: rememberedId(entry.id, thing.sandboxId) });

/**
 * The machines, wherever they are. A new one is made at the chosen
 * provider; one that exists is reached at its own, by the id it is
 * remembered by.
 */
export const machines = {
  async create(options: CreateMachine): Promise<Machine> {
    const entry = chosen();
    return named(entry, await (await entry.load()).create(options));
  },
  /** Null when it is gone for good, or at a provider this server has no key for. */
  async connect(sandboxId: string, options: ConnectMachine): Promise<Machine | null> {
    const home = await homeOf(sandboxId);
    const machine = await home?.provider.connect(home.id, options);
    return home && machine ? named(home.entry, machine) : null;
  },
  async info(sandboxId: string): Promise<MachineInfo | null> {
    const home = await homeOf(sandboxId);
    const info = await home?.provider.info(home.id);
    return home && info ? named(home.entry, info) : null;
  },
  /** At the chosen provider. */
  async find(labels: Record<string, string>): Promise<MachineInfo[]> {
    const entry = chosen();
    return (await (await entry.load()).find(labels)).map((info) => named(entry, info));
  },
  async kill(sandboxId: string): Promise<boolean> {
    const home = await homeOf(sandboxId);
    return home ? await home.provider.kill(home.id) : false;
  },
  /** The day's work of keeping paused machines (Provider.renew), wherever this server has any. */
  async renew(): Promise<void> {
    for (const entry of PROVIDERS.filter(isOn)) {
      try {
        await (await entry.load()).renew?.();
      } catch (error) {
        console.error(`[machines] ${entry.name}: the paused ones were not all renewed:`, error instanceof Error ? error.message : error);
      }
    }
  },
  /** What a machine made now would be made from: at the provider of `sandboxId` when one is given, else at the chosen one. */
  async image(kind: MachineKind, sandboxId?: string): Promise<MachineImage | null> {
    const provider = sandboxId ? (await homeOf(sandboxId))?.provider : await chosen().load();
    return provider ? await provider.image(kind) : null;
  },
};
