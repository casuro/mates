// The one call there can be, and what the window needs to draw it. It belongs to the chat of its mate, or of its app: with that off the screen, it ends.
import { useEffect, useSyncExternalStore } from "react";
import type { Voice } from "../../../web/src/lib/mate-chat/voice-call";
import { useAppState } from "../panes";
import { hush } from "../speech";
import { startCall } from "./call";
import { appOnCall, mateOnCall } from "./who";
import { windowWire, type CallWire } from "./wire";

/** "ended": by itself, because of `problem`. */
type CallView = { id: string; phase: "connecting" | "on" | "ended"; began: number; muted: boolean; lines: Voice["lines"]; problem: string };
let shown: CallView | null = null, live: { call?: Awaited<ReturnType<typeof startCall>>; wire: CallWire } | null = null;
const heard = new Set<() => void>(), listen = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
const show = (view: CallView | null) => { shown = view; heard.forEach((f) => f()); };

/** The call with this mate or app, also for a while after one that ended by itself. */
export const useCall = (id: string) => useSyncExternalStore(listen, () => (shown?.id === id ? shown : null));

let was = false;
/** Signed in to Mates Cloud and online, which a call needs. A connection that is lost for a moment and comes back changes nothing. */
export function useConnected() {
  const { link } = useAppState().cloud;
  return (was = link === "ready" || (link === "connecting" && was));
}

/** `app`: `id` is an app's, and the call is with its builder. `blocked`: why Casuro would refuse it now. */
export async function call({ id, app }: { id: string; app?: boolean }, blocked: string | null) {
  endCall();
  const view: CallView = { id, phase: "connecting", began: 0, muted: false, lines: [], problem: "" };
  if (blocked) return show({ ...view, phase: "ended", problem: blocked });
  hush();
  const mine: NonNullable<typeof live> = (live = { wire: windowWire() }), is = () => live === mine;
  const change = (to: Partial<CallView>) => { if (is()) show({ ...shown!, ...to }); };
  const ended = (problem: string) => { if (!is()) return; if (problem) change({ phase: "ended", muted: false, problem }); else show(null); live = null; };
  show(view);
  try {
    mine.call = await startCall({ api: window.api, who: (app ? appOnCall : mateOnCall)(id, window.api), wire: mine.wire, started: () => change({ phase: "on", began: Date.now() }), lines: (lines) => change({ lines }), ended });
    if (!is()) mine.call.end();
  } catch (e) { mine.wire.close(); ended((e as Error).message); }
}

/** Ends the call, or puts away what is said of one that ended. The work goes on. */
export function endCall() {
  const was = live;
  live = null;
  was?.call?.end();
  if (shown) show(null);
}
export function muteCall(muted: boolean) { live?.wire.mute(muted); if (shown) show({ ...shown, muted }); }
/** What was typed meanwhile, for the voice to know. */
export const typedInCall = (id: string, text: string) => { if (shown?.id === id) live?.call?.typed(text); };
export const soundNow = () => ({ levels: live?.wire.levels() ?? [0, 0, 0], speaking: live?.wire.speaking() ?? false });

const here = new Map<string, number>();
/** A call ends once its chat is nowhere on the screen. Moved to another pane, the chat is gone for a moment. */
export function useCallHere(id: string) {
  useEffect(() => {
    here.set(id, (here.get(id) ?? 0) + 1);
    return () => {
      here.set(id, here.get(id)! - 1);
      setTimeout(() => { if (!here.get(id) && shown?.id === id) endCall(); }, 200);
    };
  }, [id]);
}
