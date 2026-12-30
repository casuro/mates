import { useSyncExternalStore } from "react";
import { complain } from "../lib";
import { openedApp } from "./data";

// The dialogs about apps that any part can ask for; AppDialogs draws them.

export type AppAsked = { what: "new" } | { what: "settings" | "rename" | "delete" | "data"; appId: string };
let asked: AppAsked | null = null;
const listeners = new Set<() => void>();
export function askApp(next: AppAsked | null) { asked = next; listeners.forEach((l) => l()); }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useAppAsked = () => useSyncExternalStore(subscribe, () => asked);

/** Puts it live. An update that changes what the live app keeps is shown to the person first. */
export async function publish(appId: string) {
  try {
    if ((openedApp(appId) ?? await window.api.apps.get(appId)).newData) askApp({ what: "data", appId }); else await window.api.apps.publish(appId);
  } catch (e) { complain(e); }
}
