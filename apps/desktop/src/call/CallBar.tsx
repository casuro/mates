// A call with a mate or an app's builder, on top of its message box, and the button beside Send that starts one: the web app's (apps/web/src/components/mates/voice-button.tsx),
// with whoever it is on their phone (panels/PhonePanel.tsx).
import { useEffect, useRef, useState } from "react";
import { Portrait } from "../Avatar";
import { BlockedButton } from "../BlockedButton";
import { CircleAlert, Mic, MicOff, PhoneOff, X } from "../icons";
import { Button, IconButton } from "../kit";
import { attempt, cn, elapsed, useNow } from "../lib";
import { useAppState } from "../panes";
import type { Mate } from "../types";
import { call as ring, endCall, muteCall, soundNow, useCall, useCallHere, useConnected } from "./store";

const round = "flex size-7 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-offset-2 disabled:opacity-40";
const WAVE = [28, 96, 192, 96, 28]; // the start button's bars, in a 256 box
const REST = [6, 11, 6]; // the call's, while nobody talks

/** Whom it is with. `app`: the builder of the app `id`. */
type Of = Pick<Mate, "id" | "name" | "face" | "avatar" | "status" | "doing"> & { app?: boolean };

/** Only there while a call can be made. */
export function CallButton({ of, disabled }: { of: Of; disabled?: boolean }) {
  const { account } = useAppState().cloud, call = useCall(of.id), connected = useConnected();
  return connected && !call && (
    <button type="button" aria-label="Talk" title="Start a call" disabled={disabled} onClick={() => void ring(of, account?.blocked ?? account?.callsOff ?? null)} className={cn(round, "size-8! bg-primary text-primary-foreground hover:bg-primary/90")}>
      <svg width={16} height={16} viewBox="0 0 256 256" fill="currentColor" aria-hidden>{WAVE.map((h, i) => <rect key={i} x={30 + i * 44} y={128 - h / 2} width={20} height={h} rx={10} />)}</svg>
    </button>
  );
}

/** Three bars that follow whoever is talking, the strongest part in the middle. */
function Bars({ speaking }: { speaking: (is: boolean) => void }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let frame = 0;
    const eased = [0, 0, 0];
    const draw = () => {
      const { levels: [low, middle, high], speaking: is } = soundNow();
      speaking(is);
      [middle, low, high].forEach((v, i) => {
        eased[i] += (v - eased[i]) * (v > eased[i] ? 0.45 : 0.16); // up fast, down slowly
        const b = bars.current[i];
        if (b) b.style.height = `${REST[i] + eased[i] * (19 - REST[i])}px`;
      });
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [speaking]);
  return <span aria-hidden className="mr-1.5 flex h-5 w-4 items-center justify-center gap-[3px]">{REST.map((height, i) => <span key={i} ref={(el) => { bars.current[i] = el; }} className="w-[3px] rounded-full bg-current" style={{ height }} />)}</span>;
}

export function CallBar({ of }: { of: Of }) {
  useCallHere(of.id);
  const call = useCall(of.id);
  return call && <Open of={of} call={call} />;
}

function Open({ of, call: { phase, began, muted, lines, problem } }: { of: Of; call: NonNullable<ReturnType<typeof useCall>> }) {
  const { account, server } = useAppState().cloud, connected = useConnected(), [heard, setHeard] = useState(false), now = useNow(1000, phase === "on"), box = useRef<HTMLDivElement>(null);
  const over = phase === "ended", waits = phase === "connecting", talking = heard && !over, working = of.status === "working";
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines]);
  const what = waits ? "Connecting" : talking ? "Speaking" : of.status === "waiting" ? "Needs you" : working ? of.doing || "Working" : muted ? "Muted" : "Listening";
  return (
    <section aria-label={`Call with ${of.name}`} className="appear mb-1.5 cursor-default rounded-lg bg-tint/8 p-1.5 dark:bg-tint/4" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2.5">
        <span className={cn("rounded-[13px] ring-2 transition-shadow duration-200", talking ? "ring-casuro-blue" : "ring-transparent")}><Portrait face={of.face} avatar={of.avatar} at="phone" size={44} /></span>
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline gap-2"><span className="truncate font-medium text-foreground">{of.name}</span>{phase === "on" && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{elapsed(Math.max(0, now - began))}</span>}</p>
          {over ? <p role="alert" data-selectable title={problem} className="flex items-start gap-1 text-xs leading-4 text-destructive"><CircleAlert size={13} className="mt-px" /><span className="line-clamp-2">{problem}</span></p>
            : <p role="status" title={what} className="truncate text-xs leading-4 text-muted-foreground"><span className={cn((waits || (working && !talking)) && "shimmer")}>{what}</span></p>}
        </div>
        {over ? <>
          {account?.blocked ? <BlockedButton account={account} server={server} /> : connected && !account?.callsOff && <Button kind="quiet" small onClick={() => void ring(of, null)}>Call again</Button>}
          <IconButton label="Dismiss" onClick={endCall}><X size={14} /></IconButton>
        </> : (
          <div className={cn("flex shrink-0 items-center gap-1", talking ? "text-casuro-blue" : "text-muted-foreground")}>
            <Bars speaking={setHeard} />
            <button type="button" aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"} aria-pressed={muted} disabled={waits} onClick={() => muteCall(!muted)} className={cn(round, muted ? "bg-foreground text-background hover:bg-foreground/85" : "text-muted-foreground hover:bg-tint/10 hover:text-foreground")}>{muted ? <MicOff size={15} /> : <Mic size={15} />}</button>
            <button type="button" aria-label="End call" title="End call" onClick={endCall} className={cn(round, "bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive/70 dark:hover:bg-destructive/80")}><PhoneOff size={14} /></button>
          </div>
        )}
      </div>
      {!over && lines.length > 0 && (
        <div ref={box} aria-live="polite" data-selectable className="mt-1.5 flex max-h-[116px] flex-col gap-1 overflow-hidden px-1 pb-0.5 text-xs leading-[18px]">
          {lines.map((l, i) => <p key={i} className={cn("max-w-[88%] shrink-0 text-pretty", l.who === "you" ? "self-end text-right text-foreground" : "self-start text-muted-foreground")}><span className="sr-only">{l.who === "you" ? "You: " : `${of.name}: `}</span>{l.text}</p>)}
        </div>
      )}
    </section>
  );
}
