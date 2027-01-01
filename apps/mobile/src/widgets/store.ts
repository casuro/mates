import { ExtensionStorage } from "@bacons/apple-targets";
import * as Application from "expo-application";
import { randomUUID } from "expo-crypto";
import { connection, onDisconnect } from "@/lib/connection";
import type { Connection } from "@/lib/connection-types";
import { KEY, readSnapshot, snapshotOf, type Place, type Snapshot, type Source } from "./snapshot";

// The widgets' snapshot where they can read it: the App Group, which is named
// after the app's id here, in the extensions and in app.json alike
// (targets/widgets/expo-target.config.js checks that one).

const group = new ExtensionStorage(`group.${Application.applicationId}`);

/** The place being left. Its screens are still there while it is cleaned up, and must not write again what was just cleared. */
let leaving: Connection | null = null;

export const keptSnapshot = (): Snapshot | null => readSnapshot(group.get(KEY));

/** Nothing of whoever it was stays, on the widgets either. */
export function clearSnapshot(): void {
  if (group.get(KEY) === null) return;
  group.remove(KEY);
  ExtensionStorage.reloadWidget();
}

/** iOS counts how often widgets are drawn again, so they only are when there is something new. */
export function writeSnapshot(of: { place: Place; account: string; mates: readonly Source[] }): void {
  const here = connection();
  if (here === null || here === leaving) return;
  const kept = group.get(KEY);
  const next = JSON.stringify(snapshotOf(of, readSnapshot(kept), Date.now(), randomUUID));
  if (next === kept) return;
  group.set(KEY, next);
  ExtensionStorage.reloadWidget();
}

onDisconnect((was) => {
  leaving = was;
  clearSnapshot();
});
