import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { createConnections, type ConnectionState } from "./connection-core";
import type { Connection, ServerConnection } from "./connection-types";
import { CLOUD } from "./env-cloud";

// Where this phone's mates are, one place at a time: Mates Cloud, a server
// of somebody's own, or a Mac. Kept in the Keychain, which outlives an
// update. What opens the place is kept apart, by whoever it belongs to,
// and goes with `onDisconnect`.
//
// Versions before this one knew only Mates Cloud and kept nothing here. With
// nothing kept, Clerk's own saved client says whether somebody may be signed
// in: without one the first screen shows at once, and with one the splash
// stays until Clerk has read it (cloud-auth.tsx calls `settleCloud`), as it
// always did. So neither sees the other's screen first.

const KEY = "mates.connection";
/** Clerk's name for the saved client (@clerk/expo, CLERK_CLIENT_JWT_KEY). */
const CLERK_CLIENT = "__clerk_client_jwt";
/** Not carried to another phone in a backup: what opens the place is not either. Readable while the phone is locked, as iOS may start the app then. */
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const connections = createConnections({
  read: () => SecureStore.getItem(KEY, options),
  write: (kept) => SecureStore.setItemAsync(KEY, kept, options),
  hadCloud: () => CLOUD !== null && Boolean(SecureStore.getItem(CLERK_CLIENT)),
});
connections.load();
if (!connections.state().loaded) {
  const waiting = AppState.addEventListener("change", () => {
    connections.load();
    if (connections.state().loaded) waiting.remove();
  });
}

/** The connection now. Null: none, or not known yet. */
export const connection = (): Connection | null => connections.state().connection;

export function useConnection(): ConnectionState {
  return useSyncExternalStore(connections.subscribe, connections.state);
}

/** The server of somebody's own the phone is connected to, for what is said or left out there. */
export function useOwnServer(): ServerConnection | null {
  const { connection } = useConnection();
  return connection?.kind === "server" ? connection : null;
}

/** What a place is called in a sentence. */
export const placeName = (place: Connection): string => (place.kind === "cloud" ? "Mates Cloud" : place.name);

/**
 * Connects the phone to a place. Another one it was connected to is left
 * first, as `disconnect` does. `open` runs after that and before the app
 * shows the new place: keep there what opens it.
 */
export const connect = (next: Connection, open?: () => Promise<void> | void): Promise<void> => connections.connect(next, open);

/** Leaves the place: runs what `onDisconnect` was given, then forgets it. Nobody is signed in after it, even when nobody could be reached. */
export const disconnect = (): Promise<void> => connections.disconnect();

/** Runs before a place is left, while the phone is still connected to it, in the order given. Each has a few seconds. */
export const onDisconnect = (clean: (was: Connection) => Promise<void> | void): void => connections.onDisconnect(clean);

/** For cloud-auth.tsx alone. */
export const askingCloud = (): boolean => connections.asking();
export const settleCloud = (signedIn: boolean): void => connections.settle(signedIn);
