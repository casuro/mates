import * as Notifications from "expo-notifications";
import { onDisconnect } from "@/lib/connection";
import type { MacConnection } from "@/lib/connection-types";
import { consentFor, forgetConsent, forgetKey, linkTo, savedKey } from "./device";
import { forgetDrafts } from "./drafts";
import { forgetKept, keepFor } from "./keep";
import { lockedOut } from "./link";
import { forgetNotifyWish } from "./notify-wish";
import { macSession, type Session } from "./session";

// The one Mac this phone is connected to, started by the provider
// (provider.tsx), and what happens when the phone leaves it.

let current: { mac: string; session: Session } | null = null;
const listeners = new Set<() => void>();

const set = (next: typeof current) => {
  current = next;
  for (const listener of listeners) listener();
};

export const currentSession = (): Session | null => current?.session ?? null;
export function onCurrent(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Returns what stops it. */
export function startSession(mac: MacConnection): () => void {
  const own = savedKey(mac.key);
  const session = macSession({ connect: (events) => (own ? linkTo(mac, own, events) : lockedOut), keep: keepFor(mac.key), consent: consentFor(mac.key) });
  current?.session.close();
  set({ mac: mac.key, session });
  return () => {
    session.close();
    if (current?.session === session) set(null);
  };
}

/** The Mac is told goodbye if it is there, and not waited for. */
const GOODBYE_MS = 2_000;

onDisconnect(async (was) => {
  if (was.kind !== "mac") return;
  const session = current?.mac === was.key ? current.session : null;
  if (session) {
    await Promise.race([session.leave().catch(() => undefined), new Promise((done) => setTimeout(done, GOODBYE_MS))]);
    // It writes down the last of it, and then nothing: what is forgotten below stays so.
    session.close();
  }
  await forgetConsent(was.key);
  forgetKept();
  forgetDrafts();
  await forgetNotifyWish();
  await forgetKey(was.key);
  // What is still in Notification Center opens chats of this Mac.
  await Notifications.dismissAllNotificationsAsync();
});
