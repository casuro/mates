import { fetch } from "expo/fetch";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { connect } from "./connection";
import type { ServerConnection } from "./connection-types";
import { CLOUD } from "./env-cloud";
import {
  codeFrom,
  createServerSession,
  openWithCode,
  openWithPassword,
  signInPage,
  endSession,
  type Opened,
  type ServerSession,
} from "./server-session";
import { findServer, type Fetch } from "./servers";

// Signing in to a server of somebody's own, and the session that comes of
// it, on this phone: the storage, the browser sheet and the randomness that
// server-session.ts and servers.ts are handed.

const KEY = "mates.server-session";
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
/** Expo's own fetch: React Native's follows a redirect whatever it is told. */
const ask = fetch as unknown as Fetch;
const storage = {
  read: () => SecureStore.getItem(KEY, options),
  write: (kept: string | null) => (kept === null ? SecureStore.deleteItemAsync(KEY, options) : SecureStore.setItemAsync(KEY, kept, options)),
};

let current: ServerSession | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
export function onServerSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The session on the server the phone is connected to, signed in or not. */
export function sessionOn(server: ServerConnection): ServerSession {
  if (current?.server.key !== server.key) current = createServerSession({ server, storage, fetch: ask, changed });
  return current;
}

/** Http to this computer is for trying a server out from the Simulator. */
export const lookUp = (address: string): Promise<ServerConnection> => findServer(address, { fetch: ask, cloudUrl: CLOUD?.appUrl, local: __DEV__ });

/** What the server lists this phone as. */
const deviceName = () => Device.deviceName || Device.modelName || "iPhone";
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Signs in on the server's own page, in the system's sign-in sheet, so
 * whichever way its team signs in works and the phone sees no password.
 * Null when the person closed the sheet.
 *
 * The sheet is not a private one (`preferEphemeralSession`): somebody signed
 * in to the server in Safari only has to press Allow, and connecting a
 * plugin opens the same sheet later and needs to find them signed in there.
 */
export async function signInOnPage(server: ServerConnection): Promise<Opened | null> {
  const verifier = hex(Crypto.getRandomBytes(32));
  const state = hex(Crypto.getRandomBytes(32));
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 });
  const challenge = digest.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const result = await WebBrowser.openAuthSessionAsync(signInPage(server, challenge, state), "mates://signed-in", { preferEphemeralSession: false });
  if (result.type !== "success") return null;
  const code = codeFrom(result.url, state);
  if (!code) throw new Error("This sign-in is over. Try again.");
  return openWithCode(ask, server, code, verifier, deviceName());
}

/** An older server has no page for a phone. */
export const signInWithPassword = (server: ServerConnection, who: { email: string; password: string }): Promise<Opened> =>
  openWithPassword(ask, server, who, deviceName());

/** Signed in, but the person has gone from the screen: nobody has this session. */
export const giveUp = (server: ServerConnection, opened: Opened): Promise<void> => endSession(ask, server, opened.session);

/** Connects the phone to the server it was just signed in to. `clean` runs first when it was signed in there before, maybe as somebody else. */
export function connectServer(server: ServerConnection, opened: Opened, clean: () => Promise<void> | void): Promise<void> {
  return connect(server, async () => {
    await clean();
    current = createServerSession({ server, storage, opened, fetch: ask, changed });
    await current.stored();
    changed();
  });
}
