import { useSyncExternalStore } from "react";
import type { Id } from "@/lib/convex";

// Which mate's computer is up in the big sheet. The small picture opens it
// and is gone once the mate finishes; the sheet stays, so it cannot be the
// small picture's own.

let watched: Id<"mates"> | null = null;
const listeners = new Set<() => void>();

export function watchComputer(mateId: Id<"mates"> | null): void {
  watched = mateId;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWatching(mateId: Id<"mates">): boolean {
  return useSyncExternalStore(subscribe, () => watched === mateId);
}
