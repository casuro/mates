import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useIsFocused, usePathname } from "expo-router";
import { mateLink } from "@/lib/deep-links";
import type { Voice } from "@/lib/mate-chat";
import { callRunning } from "@/lib/use-voice-call";
import { mayTalk } from "./snapshot";
import { keptSnapshot } from "./store";

// A widget's links: mates://mate/<id> opens that mate's chat, and with
// ?talk=1 and the snapshot's key it starts a call there (`mayTalk` says why
// it takes a key). What a link asked for waits here, and never in a screen's
// own address: that can be opened from outside, is kept by the navigator, and
// is read again whenever the screen is.

/** The mate may take this long to be there: the app is starting, or has no connection yet. */
const OPEN_MS = 2 * 60_000;
/** The microphone does not turn on long after the tap. */
const TALK_MS = 30_000;

type Asked = { mateId: string; talk: boolean; at: number };
let asked: Asked | null = null;
let talk: Asked | null = null;
const listeners = new Set<() => void>();
function set(nextAsked: Asked | null, nextTalk: Asked | null) {
  asked = nextAsked;
  talk = nextTalk;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * The mate a mates:// link names and whether it may start a call with it, or
 * null when it is another link. The key is not used up: a widget keeps its
 * link, and is tapped again.
 */
export function readMateLink(url: string): { mateId: string; talk: boolean } | null {
  const link = mateLink(url);
  return link && { mateId: link.mateId, talk: mayTalk(link, keptSnapshot()) };
}

/** False: it is another link. */
export function askForMate(url: string): boolean {
  const link = readMateLink(url);
  if (link) set({ ...link, at: Date.now() }, null);
  return link !== null;
}

/**
 * Opens what a link asked for, once the mates are known. One that is not
 * there opens nothing: the link may be of another account, or of anybody's
 * making. `address`: where a chat is, without the id.
 */
export function useMateLinks(mates: readonly { id: string }[] | null, address: string, open: (mateId: string) => void): void {
  const now = useSyncExternalStore(subscribe, () => asked);
  const pathname = usePathname();
  const last = useRef({ pathname, open });
  useEffect(() => {
    last.current = { pathname, open };
  });
  useEffect(() => {
    if (!now || !mates) return;
    const there = Date.now() - now.at < OPEN_MS && mates.some((mate) => mate.id === now.mateId);
    set(null, there && now.talk ? now : null);
    if (there && last.current.pathname !== `${address}/${now.mateId}`) last.current.open(now.mateId);
  }, [now, mates, address]);
}

/**
 * Starts the call a widget asked for, once: when the chat is on the screen
 * and ready. `blocked`: whether a call is refused now, undefined until known.
 */
export function useTalkAsked(mateId: string, ready: boolean, blocked: boolean | undefined, { state, toggle }: Voice): void {
  const now = useSyncExternalStore(subscribe, () => talk);
  const focused = useIsFocused();
  const due = now?.mateId === mateId && focused && ready && blocked !== undefined;
  useEffect(() => {
    if (!due) return;
    const start = () => {
      // iOS gives the microphone only to an app that is on the screen.
      if (AppState.currentState !== "active" || !talk) return;
      const late = Date.now() - talk.at > TALK_MS;
      set(asked, null);
      if (!late && !blocked && state === "off" && !callRunning()) toggle();
    };
    start();
    const subscription = AppState.addEventListener("change", start);
    return () => subscription.remove();
  }, [due, blocked, state, toggle]);
}
