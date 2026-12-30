import { useEffect, useSyncExternalStore } from "react";
import { Play, Stop } from "./icons";
import { cn } from "./lib";
import { hush } from "./speech";

// How the voices sound: OpenAI's own samples, played from where its playground has them (index.html allows that address). One plays at a time.

const FROM = "https://cdn.openai.com/API/voice-previews/";
/** Those whose file is not <id>.wav. */
const FILES: Record<string, string> = {
  marin: "marin.flac", nuri: "nuri-de-refreshed-v2.wav", juni: "juni-de.wav", flitz: "flitz-de-balanced.wav", brise: "brise-fr-complete-ending.wav", sillage: "sillage-fr.wav",
  nira: "nira-hi.wav", harema: "harema-ja-natural-script.wav", shida: "shitan-ja-natural-script.wav", noeul: "noeul-ko-yangbanghyang.wav",
};

let playing: { key: string; audio: HTMLAudioElement } | null = null;
const heard = new Set<() => void>(), listen = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
const tell = () => heard.forEach((f) => f());
function stop(key?: string) { if (!playing || (key && playing.key !== key)) return; playing.audio.pause(); playing = null; tell(); }
function play(key: string, voice: string) {
  hush(); stop();
  const audio = new Audio(FROM + (FILES[voice] ?? `${voice}.wav`)), over = () => { if (playing?.audio === audio) stop(); };
  playing = { key, audio };
  audio.onended = audio.onerror = over;
  audio.play().catch(over);
  tell();
}

/** Plays it, or stops it, also by going away. `place` tells two buttons of one voice apart. */
export function VoiceSample({ voice, place, name, className }: { voice: string; place: string; name: string; className?: string }) {
  const key = `${place}:${voice}`, on = useSyncExternalStore(listen, () => playing?.key === key);
  useEffect(() => () => stop(key), [key]);
  return <button type="button" aria-label={on ? `Stop ${name}` : `Listen to ${name}`} title={on ? "Stop" : "Listen"} onClick={() => (on ? stop(key) : play(key, voice))} className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-tint/10 hover:text-foreground focus-visible:outline-offset-[-2px]", className)}>{on ? <Stop size={12} /> : <Play size={13} />}</button>;
}
