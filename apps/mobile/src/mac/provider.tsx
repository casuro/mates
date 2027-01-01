import { createContext, use, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AppState } from "react-native";
import { useConnection } from "@/lib/connection";
import { currentSession, onCurrent, startSession } from "./current";
import type { Session, Snapshot } from "./session";

// Around every screen of the app while the phone is connected to a Mac
// (app/_layout.tsx): keeps the connection, and finds the Mac again as soon as
// the app is back on the screen. Put away it hangs up, for the Mac notifies
// only a phone that is not there.

const MacContext = createContext<Session | null>(null);

export function MacProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection();
  const mac = connection?.kind === "mac" ? connection : null;
  const session = useSyncExternalStore(onCurrent, currentSession);

  useEffect(() => {
    if (!mac) return;
    return startSession(mac);
  }, [mac]);

  useEffect(() => {
    if (!session) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") session.wake();
      else if (state === "background") session.rest();
    });
    return () => subscription.remove();
  }, [session]);

  // For the moment before the first effect ran.
  if (!session) return null;
  return <MacContext value={session}>{children}</MacContext>;
}

export function useMac(): Session {
  const session = use(MacContext);
  if (!session) throw new Error("useMac is for the screens under MacProvider");
  return session;
}

/** The part of what is known that a screen draws; it draws again when that part changed. */
export function useMacPart<T>(part: (now: Snapshot) => T): T {
  const session = useMac();
  return useSyncExternalStore(session.subscribe, () => part(session.get()));
}
