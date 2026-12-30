import { useEffect, useId, useRef, useState } from "react";
import { isEnded, isWhole } from "../cloud";
import { Button } from "../kit";
import { cn, remember, useCover } from "../lib";
import { lastMate, useSettings } from "../panes";
import type { State } from "../types";
import { burst } from "./confetti";
import "./first.css";
import { FIRST_RUN, isFirst, pagesFor, RUN_ON } from "./first-run";
import { FirstMate, FORM } from "./FirstMate";
import { SCENES } from "./scenes";
import { SEEN } from "./stage";

/** The first start, over the app: a welcome, what there is, played in the app itself, and the first mate, whose chat then opens. */
export function FirstRun({ state }: { state: State }) {
  const [shown, setShown] = useState<boolean | null>(null), { shown: settings } = useSettings();
  if (shown === null) {
    const used = state.mates.length > 0 || !!state.cloud.server?.own || !!state.apps?.length || !!state.projects?.length || !!lastMate() || isEnded(state);
    const first = isFirst({ kept: remember.get(FIRST_RUN), used, whole: isWhole(state, "cloud") });
    if (first !== null) setShown(first);
  }
  useEffect(() => { if (shown === false) remember.set(FIRST_RUN, "done"); }, [shown]); // however it ended, it does not come back by itself
  return shown && !settings ? <Pages state={state} onEnd={() => setShown(false)} /> : null;
}

/** The card has one size on every page, and is drawn smaller as a whole in a window that is too low or too narrow for it. */
const CARD = { width: SEEN.width + 12, height: 600, air: 12 };
const fits = () => Math.min(1, (window.innerWidth - 2 * CARD.air) / CARD.width, (window.innerHeight - 2 * CARD.air) / CARD.height);
/** The button's words, each with the width it has then. */
const WORDS = { "Let’s go": 68, Next: 50, Create: 60, Done: 52 };
/** The mouth of the party popper in public/first/welcome.webp, as parts of the picture, and where it points. */
const POPPER = { x: 0.38, y: 0.5, towards: -2.3 };
/** What takes the arrow keys for itself. */
const FIELDS = "input, textarea, select, [contenteditable], [role=menu], [role=radiogroup]";

function Pages({ state, onEnd }: { state: State; onEnd: () => void }) {
  const box = useRef<HTMLDialogElement>(null), id = useId(), [now, setNow] = useState(0), [able, setAble] = useState(false), [ways, setWays] = useState(false), [making, setMaking] = useState(false), [scale, setScale] = useState(fits);
  // One that is just being made does not take its own page away.
  const pages = pagesFor({ wingmate: !!state.wingmate, mates: state.mates.length > 0 && !making }), at = Math.min(now, pages.length - 1), last = at === pages.length - 1, page = pages[at], welcome = at === 0;
  // The one before stays until it has faded.
  const [was, setWas] = useState<{ at: number; before: number | null }>({ at, before: null });
  if (was.at !== at) setWas({ at, before: was.at });
  const word = page.id === "first" ? "Create" : last ? "Done" : at ? "Next" : "Let’s go";
  useCover();
  useEffect(() => { const el = box.current!; el.showModal(); el.focus(); return () => el.close(); }, []);
  useEffect(() => { const fit = () => setScale(fits()); window.addEventListener("resize", fit); return () => window.removeEventListener("resize", fit); }, []);
  useEffect(() => {
    // Cmd+Return is the window's button on every page; Cmd+[ and the arrows go through them.
    const key = (e: KeyboardEvent) => {
      const on = e.target as Element, plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !on.closest?.(FIELDS);
      const way = e.metaKey && e.key === "Enter" ? "next" : (e.metaKey && !e.shiftKey && e.key === "[") || (plain && e.key === "ArrowLeft") ? "back" : plain && e.key === "ArrowRight" ? "on" : null;
      if (!way || e.repeat || e.isComposing || [...document.querySelectorAll("dialog[open]")].at(-1) !== box.current || on.closest?.("[role=menu]")) return;
      e.preventDefault(); e.stopPropagation(); box.current!.querySelector<HTMLElement>(`[data-go~=${way}]`)?.click();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  // Out of the party popper in the picture, each time the welcome is there. What is in the air comes down by itself when the page goes on.
  const canvas = useRef<HTMLCanvasElement>(null), picture = useRef<HTMLImageElement>(null), falling = useRef(() => {});
  useEffect(() => {
    if (!welcome) return;
    const timer = setTimeout(() => { const r = picture.current!.getBoundingClientRect(); falling.current(); falling.current = burst(canvas.current!, r.x + r.width * POPPER.x, r.y + r.height * POPPER.y, POPPER.towards); }, 500);
    return () => clearTimeout(timer);
  }, [welcome]);
  useEffect(() => () => falling.current(), []);

  const next = () => { if (page.id === "first") box.current!.querySelector<HTMLFormElement>(`#${FORM}`)?.requestSubmit(); else if (last) onEnd(); else setNow(at + 1); };
  // Goes with its button, so the keys stay with the window.
  const back = () => { setNow(at - 1); if (at === 1 || document.activeElement?.closest(`#${FORM}`)) box.current!.focus(); }; // what had the focus goes away with its page

  return (
    <dialog ref={box} tabIndex={-1} data-first-run aria-labelledby={`${id}-title`} aria-describedby={`${id}-line`} onCancel={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); if (!making) onEnd(); }}
      className="first plain-focus fixed inset-0 m-0 size-full max-h-none max-w-none overflow-clip bg-black/40 text-foreground backdrop:bg-transparent! open:block">
      <div aria-hidden className="drag absolute inset-x-0 top-0 h-8" />
      <section className="window absolute top-1/2 left-1/2 flex flex-col rounded-2xl bg-popover p-1.5 shadow-[0_24px_60px_-12px_rgb(0_0_0/0.38),0_0_0_1px_light-dark(rgb(16_18_26/0.05),rgb(255_255_255/0.14))] [--surface:var(--popover)]"
        style={{ width: CARD.width, height: CARD.height, marginLeft: -CARD.width / 2, marginTop: -CARD.height / 2, scale }}>
        <div className="relative shrink-0 overflow-clip rounded-[10px] bg-casuro-muted after:pointer-events-none after:absolute after:inset-0 after:rounded-[10px] after:border after:border-border dark:bg-muted" style={{ height: SEEN.height }}>
          {pages.map((p, i) => {
            const on = i === at, look = cn("scene absolute inset-0", on ? "now" : "pointer-events-none opacity-0");
            if (p.id === "first") return <div key={p.id} inert={!on} className={cn(look, "flex")}><FirstMate state={state} onAble={setAble} onWays={setWays} onMaking={setMaking} onMade={onEnd} /></div>;
            if (!on && i !== was.before) return null;
            if (p.id === "welcome") return <div key={p.id} className={look}><img ref={picture} src="./first/welcome.webp" alt="" draggable={false} className="hello size-full object-cover" /></div>;
            const Scene = SCENES[p.id];
            return Scene && <div key={p.id} className={look}><Scene playing={on} /></div>;
          })}
        </div>
        <div className="flex flex-1 items-center gap-1 pr-2 pl-2.5">
          <div className="relative mr-auto h-10 flex-1">
            {pages.map((p, i) => {
              const on = i === at;
              return (
                <div key={p.id} aria-hidden={!on} className={cn("words absolute inset-0", on ? "now" : i < at ? "-translate-x-3.5 opacity-0" : "translate-x-3.5 opacity-0")}>
                  <h2 id={on ? `${id}-title` : undefined} className="text-[15px] leading-5 font-semibold tracking-[-0.01em]">{p.title}</h2>
                  <p id={on ? `${id}-line` : undefined} className="text-[13px] leading-5 whitespace-nowrap text-muted-foreground">{p.id === "first" && ways ? RUN_ON : p.line}</p>
                </div>
              );
            })}
          </div>
          <Button kind="plain" disabled={making} onClick={onEnd} className="h-7 rounded-lg px-2 text-[13px]">Skip</Button>
          {!welcome && <Button kind="plain" data-go="back" disabled={making} onClick={back} className="h-7 rounded-lg px-2 text-[13px]">Back</Button>}
          <button type="button" data-go={last ? "next" : "next on"} aria-label={word} disabled={page.id === "first" && (!able || making)} onClick={next} style={{ width: WORDS[word] }}
            className="go relative ml-1 h-7 shrink-0 overflow-clip rounded-lg bg-primary text-[13px] font-semibold text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-96 disabled:opacity-40">
            {Object.keys(WORDS).map((w) => <span key={w} aria-hidden className={cn("absolute inset-0 grid place-items-center whitespace-nowrap", w !== word && "translate-y-2.5 opacity-0")}>{w}</span>)}
          </button>
        </div>
      </section>
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 size-full" />
    </dialog>
  );
}
