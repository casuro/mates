import { useEffect, useState, type ReactNode } from "react";
import { Avatar } from "../../Avatar";
import { Mic, Phone as Handle } from "../../icons";
import { clock, cn } from "../../lib";
import { AppWindow } from "../AppWindow";
import { item, THEO, withMate } from "../made-up";
import { FULL, Stage, useFilm, useTyped, type SceneProps } from "../stage";

const SAID = [
  { mate: true, text: "Hi, it's Theo from Fern & Pine. Where is our order?" },
  { mate: false, text: "It left today. You get it on Friday." },
  { mate: true, text: "Thank you!" },
];
const asked = item("p1", "user", "Ask Nordpack about our order"), called = item("p2", "step", "Called (415) 555-0142", -0.7), reply = item("p3", "mate", "It left today and comes on **Friday**.", -0.8);
/** The phone's clock goes with the chat's. */
const NOW = clock(asked.at).replace(/\s?[ap]\.?m\.?$/i, "");

/** Waits: it rings, three times words, the end of it, the app beside it, the answer. */
const FILM = [1100, 300, 2300, 1800, 1200, 800, 900];
/** Theo calls the supplier on a phone, and says in his chat what he heard. The call is drawn as in the iPhone app (apps/mobile, call-panel.tsx). */
export default function Phone({ playing }: SceneProps) {
  const at = useFilm(FILM, playing), over = at >= 5, aside = at >= 6, done = at >= 7;
  return (
    <Stage camera={FULL} width={844}>
      <div className="absolute inset-0 bg-[linear-gradient(170deg,light-dark(#f3f6fa,#26282c),light-dark(#dde6f0,#1b1c1f))]">
        <div className={cn("absolute top-1/2 left-1/2 -translate-1/2 transition-transform duration-900 ease-[cubic-bezier(.22,1,.36,1)]", aside && "translate-x-[calc(-50%-275px)]!")}>
          <Handset><Call at={at} over={over} /></Handset>
        </div>
        <div className={cn("absolute top-1/2 right-7 flex h-[420px] w-[520px] -translate-y-1/2 overflow-hidden rounded-xl shadow-[0_0_0_1px_light-dark(rgb(16_18_26/0.12),rgb(255_255_255/0.16)),0_24px_50px_-16px_rgb(16_18_26/0.4)] transition-[opacity,transform] delay-150 duration-700 ease-[cubic-bezier(.22,1,.36,1)]", !aside && "translate-x-8 opacity-0")}>
          <AppWindow state={withMate({ ...THEO, status: done ? "idle" : "working" })} tabs={[THEO.id]} sidebar={false} items={done ? [asked, called, reply] : [asked, called]} />
        </div>
      </div>
    </Stage>
  );
}

/** A phone of no maker: a metal edge with its buttons, a thin black rim, and the island of the camera. */
const Handset = ({ children }: { children: ReactNode }) => (
  <div className="relative h-[484px] w-[238px] rounded-[44px] bg-[linear-gradient(115deg,#8d939d,#d9dde3_12%,#7d838d_30%,#a9afb8_70%,#e3e6eb_88%,#7b818b)] p-[2.5px] shadow-[0_34px_60px_-18px_rgb(16_18_26/0.45),0_10px_22px_-8px_rgb(16_18_26/0.3)]">
    {["-left-[2.5px] top-[92px] h-[18px]", "-left-[2.5px] top-[126px] h-[36px]", "-left-[2.5px] top-[172px] h-[36px]", "-right-[2.5px] top-[140px] h-[56px]"].map((at) => <i key={at} className={cn("absolute w-[3px] rounded-[1.5px] bg-[linear-gradient(#a2a8b1,#747a84)]", at)} />)}
    <div className="size-full rounded-[41.5px] bg-black p-[5.5px]">
      <div className="relative flex size-full flex-col overflow-hidden rounded-[36px] bg-[light-dark(#fff,#252525)] text-[light-dark(#10121a,#fcfcfc)]">
        <div className="flex h-[38px] shrink-0 items-center justify-between pt-1 pr-5 pl-6.5 text-[12px] font-semibold tabular-nums">
          <span>{NOW}</span>
          <span className="flex items-center gap-[5px]">
            <svg width="15" height="10" viewBox="0 0 15 10" fill="currentColor"><rect y="6.5" width="2.8" height="3.5" rx="0.8" /><rect x="4" y="4.5" width="2.8" height="5.5" rx="0.8" /><rect x="8" y="2.2" width="2.8" height="7.8" rx="0.8" /><rect x="12" width="2.8" height="10" rx="0.8" /></svg>
            <svg width="21" height="10" viewBox="0 0 21 10" fill="none"><rect x="0.5" y="0.5" width="17.5" height="9" rx="2.7" stroke="currentColor" strokeOpacity="0.4" /><rect x="2" y="2" width="12" height="6" rx="1.4" fill="currentColor" /><path d="M19.3 3.4v3.2c.7-.3 1.2-.9 1.2-1.6s-.5-1.3-1.2-1.6z" fill="currentColor" fillOpacity="0.45" /></svg>
          </span>
        </div>
        <span className="absolute top-[9px] left-1/2 h-[21px] w-[70px] -translate-x-1/2 rounded-full bg-black shadow-[0_0_0_0.5px_light-dark(transparent,rgb(255_255_255/0.08))]"><i className="absolute top-[6px] right-[7px] size-[9px] rounded-full bg-[radial-gradient(circle_at_40%_35%,#2b3a55,#0b0f18_70%)]" /></span>
        {children}
        <span className="absolute bottom-[6px] left-1/2 h-[4px] w-[84px] -translate-x-1/2 rounded-full bg-current opacity-80" />
      </div>
    </div>
  </div>
);

function Call({ at, over }: { at: number; over: boolean }) {
  const on = at >= 1 && !over, seconds = useSeconds(at >= 1, over);
  return (
    <>
      {/* In the middle together: what is said pushes the face up. */}
      <div className="flex min-h-0 flex-1 flex-col justify-center px-4 pb-2">
        <div className="flex flex-col items-center pb-2">
          <Avatar face={THEO.face} size={100} />
          <p className="mt-3 text-[21px] leading-7 font-semibold">Nordpack</p>
          <p className="text-[14px] leading-5 text-current/60 tabular-nums">{over ? "Call ended" : at < 1 ? "Calling" : `0:${String(seconds).padStart(2, "0")}`}</p>
        </div>
        <div className="flex flex-col text-[14.5px] leading-5">{SAID.map((line, i) => <Line key={line.text} {...line} on={at >= i + 2} />)}</div>
      </div>
      <div className={cn("mx-2.5 mb-[22px] flex shrink-0 items-center justify-between rounded-full bg-[light-dark(#f0f4f9,#343434)] p-1.5 transition-opacity duration-500", over && "opacity-45")}>
        <span className="flex size-[46px] items-center justify-center rounded-full bg-[light-dark(#fff,#252525)]"><Mic size={19} /></span>
        <Wave on={on && at >= 2} />
        <span className={cn("flex size-[46px] items-center justify-center rounded-full bg-[light-dark(#d64545,#e2604f)] text-white transition-transform duration-200", over && "scale-92")}><Handle size={20} className="rotate-[135deg] [&_path]:fill-current" /></span>
      </div>
    </>
  );
}

/** Theo's words at the right, theirs at the left. It has its room from the first word on, and what was said before glides up for it. */
function Line({ mate, text, on }: { mate: boolean; text: string; on: boolean }) {
  const said = useTyped(text, on, 34);
  return (
    <div className={cn("grid transition-[grid-template-rows,margin] duration-500 ease-[cubic-bezier(.22,1,.36,1)]", on ? "mt-2.5 grid-rows-[1fr]" : "grid-rows-[0fr]")}>
      <p className={cn("min-h-0 max-w-[88%] overflow-hidden", mate ? "justify-self-end text-right" : "text-current/60")}>{said}<span className="opacity-0">{text.slice(said.length)}</span></p>
    </div>
  );
}

const BARS = [[0.6, 0], [0.85, -0.23], [1, -0.51], [0.8, -0.12], [0.55, -0.37]];
/** The sound of the call: dots in silence, and bars while somebody talks. */
const Wave = ({ on }: { on: boolean }) => (
  <span className="flex h-8 items-center gap-[5px]">
    {BARS.map(([reach, late]) => <i key={reach} style={{ height: on ? 26 * reach : 9, animationDelay: `${late}s` }} className={cn("w-[5px] rounded-full bg-current transition-[height] duration-300", on ? "animate-[first-talk_.62s_ease-in-out_infinite_alternate]" : "opacity-40")} />)}
    <style>{"@keyframes first-talk { from { transform: scaleY(.3); } to { transform: scaleY(1); } }"}</style>
  </span>
);

/** Since they picked up, until it is over. */
function useSeconds(on: boolean, over: boolean) {
  const [n, setN] = useState(0), [was, setWas] = useState(on);
  if (was !== on) { setWas(on); setN(0); }
  useEffect(() => { if (!on || over) return; const t = setInterval(() => setN((s) => s + 1), 1000); return () => clearInterval(t); }, [on, over]);
  return n;
}
