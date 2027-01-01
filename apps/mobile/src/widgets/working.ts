import { useEffect, useSyncExternalStore } from "react";

// Which mates the phone saw working. A server does not say it of a mate whose
// chat is not open, so the widgets know it from the chat that is, or was when
// the person left it.

/** When each was last seen working; null while its chat is open and it is. */
let seen: ReadonlyMap<string, number | null> = new Map();
const listeners = new Set<() => void>();

function set(mateId: string, at: number | null | undefined) {
  if (seen.get(mateId) === at) return;
  const next = new Map(seen);
  if (at === undefined) next.delete(mateId);
  else next.set(mateId, at);
  seen = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useSeenWorking = () => useSyncExternalStore(subscribe, () => seen);

/** For an open chat. Until its history is there, nothing is known. */
export function useTellWorking(mateId: string, known: boolean, busy: boolean): void {
  useEffect(() => {
    if (!known) return;
    set(mateId, busy ? null : undefined);
    if (busy) return () => set(mateId, Date.now());
  }, [mateId, known, busy]);
}
