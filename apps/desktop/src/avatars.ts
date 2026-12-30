// Avatars while they are made: the last that was said of each, by its id.
import { useSyncExternalStore } from "react";
import type { AvatarMaking, MateAvatar } from "./types";

const said = new Map<string, AvatarMaking>(), listeners = new Set<() => void>();
let heard = false;
function subscribe(l: () => void) {
  if (!heard) { heard = true; window.api.avatars?.on((a) => { said.set(a.avatarId, a); listeners.forEach((tell) => tell()); }); }
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export const useMaking = (id: string | undefined) => useSyncExternalStore(subscribe, () => (id ? said.get(id) : undefined));

/** What there is of it to draw: a state that is not made yet is drawn standing. Null before that one is there. */
export function picturesOf(a: AvatarMaking): MateAvatar | null {
  const standing = a.states.standing.url;
  return standing ? { id: a.avatarId, standing, laptop: a.states.laptop.url ?? standing, phone: a.states.phone.url ?? standing } : null;
}

/** One picked in a form, with what has been made of it since. */
export function useNewest(avatar: MateAvatar | null): MateAvatar | null {
  const making = useMaking(avatar?.id);
  return (making && picturesOf(making)) ?? avatar;
}

/** One no mate got. What cannot be taken away now is cleaned up where it is kept. */
export function drop(id: string) { said.delete(id); window.api.avatars?.drop(id).catch(() => {}); }
