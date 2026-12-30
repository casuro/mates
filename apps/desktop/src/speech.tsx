import { useSyncExternalStore, type ReactNode } from "react";
import { Loader, Refresh, Stop, Volume } from "./icons";
import { cn, complain, remember, useRemembered } from "./lib";
import { useAppState } from "./panes";
import { createSpeaker, type Speaking } from "./speaker";

const heard = new Set<() => void>();
let speaker: ReturnType<typeof createSpeaker> | null = null;
// Made with the first message that is read: `window.api` may not be there while this file loads.
const mine = () => (speaker ??= createSpeaker({ api: window.api.speech!, context: (sampleRate) => new AudioContext({ sampleRate }), failed: complain, changed: () => heard.forEach((f) => f()) }));

/** Whatever is being read out loud stops: the person has something else to do or to say. */
export const hush = () => speaker?.stop();
const listen = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
/** How far the reading of this item is. null: it is not being read. */
export const useReading = (item: string): Speaking => useSyncExternalStore(listen, () => { const is = speaker?.get() ?? null; return is?.item === item ? is : null; });

/** The voice that was chosen in Settings, or else the usual one. */
export function useVoice(): [string | undefined, (id: string) => void] {
  const voices = useAppState().speech?.voices, kept = useRemembered("voice");
  return [voices?.find((v) => v.id === kept)?.id ?? voices?.[0]?.id, (id) => remember.set("voice", id)];
}

const around = 2 * Math.PI * 7;
/** Reads something out loud, or stops it. `what`, `icon`: how it is while it is quiet. Nothing when this Mac has no voice. */
export function ReadOut({ item, text, voice, what = "Read out loud", icon = <Volume size={14} />, className }: { item: string; text: string; voice?: string; what?: string; icon?: ReactNode; className?: string }) {
  const is = useReading(item), [chosen] = useVoice(), part = is?.phase === "fetching" ? is.part ?? 0 : null;
  if (!chosen || !window.api.speech) return null;
  const label = !is ? what : is.phase === "failed" ? "Try again" : "Stop", percent = part === null ? "" : `${Math.floor(part * 100)}%`;
  return (
    <button type="button" aria-label={label} title={label} aria-busy={is?.phase === "loading" || part !== null} onClick={() => mine().toggle(item, text, voice ?? chosen)}
      className={cn("flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md transition-colors hover:bg-tint/8 hover:text-chat-foreground", part !== null && "px-[5px]", is ? "text-chat-foreground" : "text-chat-hint", className)}>
      {part !== null ? <><svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden className="-rotate-90"><circle cx={8} cy={8} r={7} className="opacity-25" /><circle cx={8} cy={8} r={7} strokeDasharray={around} strokeDashoffset={around * (1 - part)} className="transition-[stroke-dashoffset] duration-200" /></svg><span className="text-xs leading-4 tabular-nums">{percent}</span></>
        : !is ? icon : is.phase === "loading" ? <Loader size={14} className="animate-spin" /> : is.phase === "failed" ? <Refresh size={14} /> : <Stop size={12} />}
    </button>
  );
}
