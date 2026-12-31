import { getRandomBytes } from "expo-crypto";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import type { KeyPair } from "../../../web/src/lib/phone-link/noise";
import type { MacConnection } from "@/lib/connection-types";
import { macLink, type Link, type LinkOptions, type Socket } from "./link";
import { fromBase64Url, pairOf, primitives, toBase64Url } from "./primitives";
import type { Consent } from "./session";

// What the phone link takes from the phone itself: its sockets, the system's
// randomness, and its Keychain, where the phone's own key stays.

const crypto = primitives(getRandomBytes);

export const newKey = (): KeyPair => crypto.keyPair();

/** On this device alone: a copy on another phone would let that one in as well. Kept for as long as the connection is (lib/connection.ts). */
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
/** One for each Mac, so that nothing left of an earlier one is taken for this one's. */
const keyName = (mac: string) => `mates.mac-key.${mac}`;
const hostName = (mac: string) => `mates.mac-host.${mac}`;

export function savedKey(mac: string): KeyPair | null {
  try {
    const kept = SecureStore.getItem(keyName(mac), options);
    return kept ? pairOf(fromBase64Url(kept)) : null;
  } catch {
    return null;
  }
}

export const saveKey = (mac: string, own: KeyPair): Promise<void> => SecureStore.setItemAsync(keyName(mac), toBase64Url(own.secret), options);

/**
 * That the person agreed to where what they write goes (ai-notice.tsx), for the pairing with this Mac. Said again for a new
 * pairing, and in another build when what is agreed to changes: then this name does too.
 */
const consentName = (mac: string) => `mates.mac-consent-1.${mac}`;
export const consentFor = (mac: string): Consent => ({
  given() {
    try {
      return SecureStore.getItem(consentName(mac), options) === "yes";
    } catch {
      return false;
    }
  },
  give: () => SecureStore.setItemAsync(consentName(mac), "yes", options),
});
export const forgetConsent = (mac: string): Promise<void> => SecureStore.deleteItemAsync(consentName(mac), options);

export async function forgetKey(mac: string): Promise<void> {
  await SecureStore.deleteItemAsync(hostName(mac), options);
  await SecureStore.deleteItemAsync(keyName(mac), options);
}

/** The name the person gave it, which iOS tells few apps; else which iPhone it is. */
function phoneName(): string {
  const name = Device.deviceName;
  return (name && name !== "iPhone" ? name : (Device.modelName ?? "iPhone")).slice(0, 60);
}

function openSocket(url: string): Socket {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  return socket as unknown as Socket;
}

/** Remembers where the Mac was found, to look there first. */
function remember(mac: string, host: string) {
  SecureStore.setItemAsync(hostName(mac), host, options).catch(() => undefined);
}

export function linkTo(
  mac: Pick<MacConnection, "hosts" | "port" | "key">,
  own: KeyPair,
  events: Pick<LinkOptions, "onState" | "onNews" | "onFound" | "code">,
): Link {
  let first: string | null = null;
  try {
    first = SecureStore.getItem(hostName(mac.key), options);
  } catch {
    // They are tried in the Mac's own order.
  }
  return macLink({
    hosts: mac.hosts,
    port: mac.port,
    key: fromBase64Url(mac.key),
    own,
    name: phoneName(),
    first,
    primitives: crypto,
    socket: openSocket,
    ...events,
    onFound(host, name) {
      if (host !== first) remember(mac.key, host);
      first = host;
      events.onFound?.(host, name);
    },
  });
}
