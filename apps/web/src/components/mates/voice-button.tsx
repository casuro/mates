"use client";

// A mate's voice call, beside Send in its message box: one button to start, and while a call is on
// three bars that move with whoever is talking, Mute and End call.

import { MicrophoneIcon, MicrophoneSlashIcon, PhoneDisconnectIcon } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { ShimmerText } from "@/components/ui/shimmer-text";
import type { Voice } from "@/lib/mate-chat/voice-call";

const FOCUS = "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-casuro-blue/60";
const ROUND = `flex shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${FOCUS}`;

const WAVE = [28, 96, 192, 96, 28]; // the start button's bars, in a 256 box

/** Three bars, each following its own part of the voice, the strongest (its low part) in the middle. */
function Bars({ voice }: { voice: Voice }) {
  const { state, levels } = voice;
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    if (state !== "on") return;
    let frame = 0;
    const eased = [0, 0, 0];
    const draw = () => {
      const [low, middle, high] = levels();
      [middle, low, high].forEach((v, i) => {
        eased[i] += (v - eased[i]) * (v > eased[i] ? 0.45 : 0.16); // up fast, down slowly
        const b = bars.current[i];
        if (b) b.style.height = `${4 + eased[i] * 12}px`;
      });
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [state, levels]);
  return (
    <span aria-hidden="true" className={cn("flex size-7 shrink-0 items-center justify-center gap-[3px] text-casuro-blue", state === "connecting" && "animate-pulse")}>
      {[0, 1, 2].map((i) => <span key={i} ref={(el) => { bars.current[i] = el; }} className="w-[3px] rounded-full bg-current" style={{ height: 4 }} />)}
    </span>
  );
}

export function VoiceButton({ voice }: { voice: Voice }) {
  if (voice.state === "off") return (
    <button type="button" onClick={voice.toggle} aria-label="Talk" title="Start a call" className={cn(ROUND, "mx-1.5 size-7 bg-casuro-dark text-casuro-dark-foreground hover:bg-casuro-dark/80")}>
      <svg width="17" height="17" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
        {WAVE.map((h, i) => <rect key={i} x={30 + i * 44} y={128 - h / 2} width="20" height={h} rx="10" />)}
      </svg>
    </button>
  );
  const mute = voice.muted ? "Unmute" : "Mute";
  return (
    <div className="mx-1.5 flex h-7 shrink-0 items-center gap-0.5 rounded-full bg-casuro-muted">
      <Bars voice={voice} />
      <button type="button" onClick={voice.mute} disabled={voice.state !== "on"} aria-label={mute} aria-pressed={voice.muted} title={mute}
        className={cn(ROUND, "size-6 disabled:cursor-default disabled:opacity-40", voice.muted ? "bg-casuro-dark text-casuro-dark-foreground" : "text-casuro-dark/70 hover:bg-casuro-dark/8 hover:text-casuro-dark")}>
        {voice.muted ? <MicrophoneSlashIcon size={13} weight="fill" aria-hidden /> : <MicrophoneIcon size={13} weight="fill" aria-hidden />}
      </button>
      <button type="button" onClick={voice.toggle} aria-label="End call" title="End call" className={cn(ROUND, "mr-0.5 size-6 bg-destructive text-white hover:bg-destructive/85")}>
        <PhoneDisconnectIcon size={13} weight="fill" aria-hidden />
      </button>
    </div>
  );
}

/** The last of what was said in the call, over the message box. */
export function CallLines({ voice }: { voice: Voice }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [voice.lines]);
  if (!voice.lines.length) return (
    <div className="flex h-9 items-center px-3 text-xs"><ShimmerText>{voice.state === "connecting" ? "Connecting" : "Listening"}</ShimmerText></div>
  );
  return (
    <div ref={box} aria-live="polite" className="flex max-h-[116px] flex-col gap-1.5 overflow-hidden px-3 pt-2 pb-2 text-xs leading-[18px]">
      {voice.lines.map((l, i) => <p key={i} className={cn("max-w-[88%] shrink-0 text-pretty", l.who === "you" ? "self-end text-right text-casuro-dark" : "self-start text-casuro-dark/60")}>{l.text}</p>)}
    </div>
  );
}
