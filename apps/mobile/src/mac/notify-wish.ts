import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

// Whether the person wants to hear of their mates while the app is closed,
// and whether a notification may say what the mate said. Kept with the
// connection to the Mac, and gone with it.

export type NotifyWish = { on: boolean; words: boolean };

const KEY = "mates.mac-notify";
/** Without the words until the person says otherwise: they pass through servers of others (app/on-mac/settings.tsx says which). */
const FIRST: NotifyWish = { on: true, words: false };

let wish: NotifyWish | null = null;
const listeners = new Set<() => void>();
const heard = () => listeners.forEach((listener) => listener());

function read(): NotifyWish {
  if (wish) return wish;
  try {
    const kept = JSON.parse(SecureStore.getItem(KEY) ?? "null") as Partial<NotifyWish> | null;
    wish = kept ? { on: kept.on !== false, words: kept.words === true } : FIRST;
  } catch {
    wish = FIRST;
  }
  return wish;
}

export function setNotifyWish(next: NotifyWish): void {
  wish = next;
  heard();
  SecureStore.setItemAsync(KEY, JSON.stringify(next)).catch(() => undefined);
}

export async function forgetNotifyWish(): Promise<void> {
  wish = FIRST;
  heard();
  await SecureStore.deleteItemAsync(KEY);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useNotifyWish = (): NotifyWish => useSyncExternalStore(subscribe, read);
