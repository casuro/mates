import type { Connection } from "./connection-types";

// Which place this phone is connected to, and leaving one (connection.ts,
// which hands in the storage). Pure; tests/mobile-connection.test.mjs.

/** `loaded` false: not known yet, so nothing is shown. */
export type ConnectionState = { loaded: boolean; connection: Connection | null };
type Clean = (was: Connection) => Promise<void> | void;

/** Kept once somebody left a place, which is not the same as never having picked one. */
const NONE = JSON.stringify({ kind: "none" });
/** A cleaner that cannot reach anybody is not waited for longer. */
const PATIENCE = 8_000;

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** What was kept, as a connection; null when it is none, or cannot be right. */
export function readConnection(kept: string): Connection | null {
  try {
    const said = JSON.parse(kept) as Record<string, unknown> | null;
    if (said?.kind === "cloud") return { kind: "cloud" };
    if (said?.kind === "server" && isText(said.key) && isText(said.name) && isText(said.appUrl) && isText(said.convexUrl)) {
      return { kind: "server", key: said.key, name: said.name, appUrl: said.appUrl, convexUrl: said.convexUrl, browser: said.browser === true };
    }
    if (said?.kind === "mac" && isText(said.key) && isText(said.name) && typeof said.port === "number" && Array.isArray(said.hosts)) {
      return { kind: "mac", key: said.key, name: said.name, port: said.port, hosts: said.hosts.filter(isText) };
    }
  } catch {
    // Not ours to read.
  }
  return null;
}

/** Whether both are the same place, whatever it is called or wherever it is found now. */
export function samePlace(a: Connection | null, b: Connection | null): boolean {
  if (!a || !b || a.kind !== b.kind) return a === b;
  return a.kind === "cloud" || a.key === (b as typeof a).key;
}

export function createConnections({
  read,
  write,
  hadCloud,
  patience = PATIENCE,
}: {
  /** Null when nothing was ever kept. Throws while the phone is locked. */
  read(): string | null;
  write(kept: string): Promise<void>;
  /** Whether this phone may still be signed in to Mates Cloud from before there was a choice. */
  hadCloud(): boolean;
  patience?: number;
}) {
  let state: ConnectionState = { loaded: false, connection: null };
  // Nothing was kept, and Mates Cloud's own sign-in says whether somebody is signed in: `settle`.
  let asking = false;
  let turn: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  const cleaners: Clean[] = [];

  const set = (connection: Connection | null) => {
    asking = false;
    state = { loaded: true, connection };
    for (const listener of listeners) listener();
  };
  const keep = async (connection: Connection | null) => {
    // Not kept, it still holds until the app closes.
    await write(connection ? JSON.stringify(connection) : NONE).catch(() => undefined);
    set(connection);
  };
  /** Runs them one after another in the order they were registered, while the connection still stands. None stops the next. */
  const clean = async (was: Connection) => {
    for (const cleaner of cleaners) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.resolve().then(() => cleaner(was)).catch(() => undefined),
        new Promise<void>((done) => {
          timer = setTimeout(done, patience);
        }),
      ]);
      clearTimeout(timer);
    }
  };
  /** One change at a time. */
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = turn.then(run);
    turn = mine.catch(() => undefined);
    return mine;
  };

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Reads what was kept; again when the phone was locked the first time. */
    load() {
      if (state.loaded || asking) return;
      let kept: string | null;
      try {
        kept = read();
        asking = kept === null && hadCloud();
      } catch {
        return;
      }
      if (!asking) set(kept === null ? null : readConnection(kept));
    },
    /** Whether Mates Cloud's sign-in has to answer first. */
    asking: () => asking,
    /** Its answer. Somebody who was signed in before there was a choice stays signed in. */
    settle(signedIn: boolean) {
      if (!asking) return;
      if (signedIn) void write(JSON.stringify({ kind: "cloud" })).catch(() => undefined);
      set(signedIn ? { kind: "cloud" } : null);
    },
    /** Leaves where the phone was, if that is another place. `open` runs after that and before the new one is shown: for keeping what opens it. */
    connect: (next: Connection, open?: () => Promise<void> | void) =>
      inTurn(async () => {
        const was = state.connection;
        if (was && !samePlace(was, next)) {
          await clean(was);
          // For a moment it is nowhere, so that no screen of the old place is taken over by the new one.
          await keep(null);
        }
        await open?.();
        await keep(next);
      }),
    disconnect: () =>
      inTurn(async () => {
        if (state.connection) await clean(state.connection);
        await keep(null);
      }),
    onDisconnect: (cleaner: Clean) => void cleaners.push(cleaner),
  };
}
