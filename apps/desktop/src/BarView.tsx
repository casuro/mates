// How Wingmate's bar is drawn, from what it is told alone. bar.tsx shows it at the top of the screen, first/scenes/Wingmate.tsx in the first steps.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { CircleAlert, Stop, Wing, X } from "./icons";
import { Button } from "./kit";
import { cn } from "./lib";
import type { BarApi, BarState, Wingmate } from "./types";

/** px: beside the notch, and what is clicked there; the corners above, where it runs into the edge of the screen. */
const SIDE = 38, EAR = 6;
const GROWS = { type: "spring", stiffness: 420, damping: 30, mass: 0.9 } as const, FOLDS = { type: "spring", stiffness: 520, damping: 44 } as const;

const FLAT = 3, FULL = 14; // px, how high a bar of the wave is in silence and at the loudest
const SILENCE = [0, 0, 0, 0];
/** The last sound levels that were heard, the newest at the right. It appears with the first one, or with `words`: from then on the person is heard. */
function Wave({ on, words, onLevel }: { on: boolean; words: boolean; onLevel: BarApi["onLevel"] }) {
  const [levels, setLevels] = useState(SILENCE), [hears, setHears] = useState(false);
  useEffect(() => {
    if (!on) return;
    let quiet: ReturnType<typeof setTimeout>;
    const off = onLevel((level) => {
      setHears(true);
      clearTimeout(quiet);
      quiet = setTimeout(() => setLevels(SILENCE), 200); // none came since
      setLevels((l) => (level || l.some(Boolean) ? [...l.slice(1), level] : l));
    });
    return () => { off(); clearTimeout(quiet); setLevels(SILENCE); setHears(false); };
  }, [on, onLevel]);
  return (
    <span data-wave className={cn("flex h-3.5 items-center gap-[2px] transition-opacity duration-200", !hears && !words && "opacity-0")}>
      {levels.map((level, i) => <span key={i} style={{ height: FLAT + level * (FULL - FLAT), transitionDuration: level > (levels[i + 1] ?? 0) ? "50ms" : "160ms" }} className="w-[2px] rounded-full bg-current transition-[height] ease-out" />)}
    </span>
  );
}

function Line({ d, to, className }: { d: string; to: number; className?: string }) {
  const still = useReducedMotion();
  return <svg aria-hidden width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className={className}>
    <m.path d={d} initial={{ pathLength: 0 }} animate={{ pathLength: to }} transition={{ duration: still ? 0 : 0.35, ease: "easeOut" }} />
  </svg>;
}

/** What is at the right of the notch. All but the check end it. */
function End({ phase, text, progress, words, onLevel, onStop }: Wingmate & Pick<BarDoes, "onLevel" | "onStop">) {
  if (phase === "done") return <Line d="M4 12.5l5 5L20 6.5" to={1} className="text-(--going)" />;
  const busy = phase === "working" || phase === "asking", shows = phase === "downloading" ? <Line d="M12 3a9 9 0 1 1-.01 0" to={Math.max(0.03, progress ?? 0)} /> : phase === "starting" || phase === "listening" || words ? <Wave on={phase !== "starting"} words={!!text} onLevel={onLevel} /> : null;
  return (
    <button type="button" aria-label={busy ? "Stop" : "Close"} onClick={onStop} className="group flex size-6 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/14 hover:text-white">
      {shows && <span className="group-hover:hidden">{shows}</span>}
      <span className={cn(shows && "hidden group-hover:block")}>{busy ? <Stop size={11} /> : <X size={14} />}</span>
    </button>
  );
}

/** The end of what was heard, where the new words are, as much as one line takes. */
const latest = (text: string) => (text.length <= 32 ? text : `…${text.slice(text.indexOf(" ", text.length - 32))}`.replace("… ", "…"));

const Slot = ({ children }: { children: ReactNode }) => <span style={{ width: SIDE }} className="flex shrink-0 items-center justify-center">{children}</span>;

type BarDoes = { /** Stays the same function. */ onLevel: BarApi["onLevel"]; onStop: () => void; onAllow: (what: NonNullable<Wingmate["what"]>) => void; onAnswer: (yes: boolean) => void; onMove: BarApi["move"]; /** Stays the same function. */ onSize?: (width: number, height: number) => void };

/** null: it folds up. */
export function BarView({ state, onLevel, onStop, onAllow, onAnswer, onMove, onSize }: { state: BarState | null } & BarDoes) {
  const [box, setBox] = useState<HTMLDivElement | null>(null), [size, setSize] = useState({ width: 0, height: 0 }), last = useRef<BarState | null>(null), still = useReducedMotion();
  // As large as what is in it, whatever changes that.
  useEffect(() => {
    if (!box) return;
    const o = new ResizeObserver(() => { const to = { width: box.offsetWidth, height: box.offsetHeight }; setSize(to); onSize?.(to.width, to.height); });
    o.observe(box);
    return () => o.disconnect();
  }, [box, onSize]);
  // It folds up with what was in it.
  if (state) last.current = state;
  const now = last.current;
  if (!now) return null;
  const { phase, text = "", what, notch } = now, lesson = ["starting", "listening", "working", "done"].includes(phase!) ? now.lesson : undefined, open = !!state && size.width > 0;
  const said = phase === "downloading" ? `Downloading ${Math.round((now.progress ?? 0) * 100)}%` : phase === "starting" ? "Starting" : phase === "listening" || now.words ? latest(text) || "Listening" : phase === "done" ? "Done" : text;
  const line = phase === "working" || (phase === "listening" && !!text), message = phase === "failed" || phase === "asking" || phase === "allow";
  const words = <m.p key={phase === "listening" || now.words ? "words" : said} role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }} className={cn(message ? "max-h-52 max-w-56 overflow-y-auto text-balance wrap-break-word whitespace-pre-line [scrollbar-width:none]" : line ? "truncate" : "sr-only")}>{said}</m.p>;
  return (
    <m.div role="group" aria-label="Wingmate" initial={{ width: Math.max(0, notch.width - 2), height: notch.width && notch.height }} transition={still ? { duration: 0 } : open ? GROWS : FOLDS}
      animate={open ? size : { width: notch.width ? notch.width - 2 : size.width * 0.6, height: notch.width && notch.height }} className="absolute top-0 left-1/2 -translate-x-1/2 text-white select-none">
      {["left", "right"].map((side) => <span key={side} aria-hidden style={{ width: EAR + 1, height: EAR, [side]: -EAR, background: `radial-gradient(circle at ${side === "left" ? 0 : 100}% 100%, transparent ${EAR - 0.5}px, #000 ${EAR}px)` }} className={cn("absolute top-0 transition-opacity duration-150", !open && "opacity-0")} />)}
      <div className="absolute inset-0 overflow-hidden rounded-b-[13px] bg-black">
        <div ref={setBox} style={{ minWidth: notch.width + 2 * SIDE }} className={cn("absolute top-0 left-1/2 w-max -translate-x-1/2 text-xs leading-4 font-medium transition-opacity duration-150", !open && "opacity-0")}>
          <div style={{ height: notch.height }} className="flex items-center justify-between">
            <Slot>{phase === "failed" ? <CircleAlert size={15} className="text-destructive" /> : <span className={cn(phase === "working" && "animate-[glide_1.8s_ease-in-out_infinite]")}><Wing size={15} /></span>}</Slot>
            {line && !lesson && !notch.width && <span className="max-w-[220px] min-w-0 text-white/85">{words}</span>}
            <Slot><End {...now} onLevel={onLevel} onStop={onStop} /></Slot>
          </div>
          {lesson ? (
            <div style={{ width: Math.max(260, notch.width + 2 * SIDE) }} className="flex flex-col items-center gap-2 px-5 pt-0.5 pb-3 text-center">
              <div role="status" className="w-full">
                <p className="truncate text-white/85 tabular-nums">{lesson.over ? "Lesson finished" : latest(text) || `Step ${lesson.at + 1} of ${lesson.of}`}</p>
                <p className="max-h-32 overflow-y-auto text-balance wrap-break-word [scrollbar-width:none]">{lesson.over ? lesson.title : lesson.do}</p>
              </div>
              {!lesson.over && <span className="flex gap-1.5"><Button small kind="quiet" disabled={!lesson.at} onClick={() => void onMove("back")}>Back</Button><Button small onClick={() => void onMove("next")}>Next</Button></span>}
            </div>
          ) : line ? !!notch.width && <div style={{ width: notch.width + 2 * SIDE }} className="px-4 pb-2 text-center text-white/85">{words}</div> : !message ? words : (
            <div className="flex flex-col items-center gap-2 px-5 pt-0.5 pb-3 text-center">
              {words}
              {what && <Button small onClick={() => onAllow(what)}>Allow</Button>}
              {phase === "asking" && <span className="flex gap-1.5"><Button small kind="quiet" onClick={() => onAnswer(false)}>No</Button><Button small onClick={() => onAnswer(true)}>Yes</Button></span>}
            </div>
          )}
        </div>
      </div>
    </m.div>
  );
}
