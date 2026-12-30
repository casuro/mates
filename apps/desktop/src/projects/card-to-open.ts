import { useEffect, useSyncExternalStore } from "react";

// A card a notification was clicked for: its board opens it once it is on the screen.

let wanted: { projectId: string; cardId: string } | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
function want(card: typeof wanted) { wanted = card; listeners.forEach((l) => l()); }

export const openCard = (projectId: string, cardId: string) => want({ projectId, cardId });
export function useCardToOpen(projectId: string, show: (cardId: string) => void) {
  const card = useSyncExternalStore(subscribe, () => wanted), cardId = card?.projectId === projectId ? card.cardId : null;
  useEffect(() => { if (cardId) { want(null); show(cardId); } }, [cardId, show]);
}
