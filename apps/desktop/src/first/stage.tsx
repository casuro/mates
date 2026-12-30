import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../lib";

// What the scenes of the first start are played on (scenes/<Name>.tsx, each `export default function Name({ playing })`).
//
// Best is a window that fits, seen FULL and still. Where it does not, the camera rests on WHOLE, so it is seen what this is, glides once to
// where things happen, and stays there: everything happens inside that one view, typing too. Its text has the app's own size there, or a little more, and its edges cut no word and no control. Lay them along the
// window's own edges: the width of the panel, and of the window, are free to choose so that they fit.

/** What it is seen through, in the shape of a Mac's screen, and the air around the whole of it. */
export const SEEN = { width: 844, height: 528 };
const AIR = 20;
/** `x`, `y`: the point of the scene in the middle; past an edge, that edge is where the view ends. `scale`: 1 is the app's own size. */
export type Camera = { x: number; y: number; scale: number };
/** All of it. */
export const WHOLE: Camera = { x: 0, y: 0, scale: 0 };
/** The scene fills the view from edge to edge, so nothing is cut. For a window of up to 844 its text has its own size or a little more. */
export const FULL: Camera = { x: 0, y: 0, scale: -1 };
/** The app's text at its own size, with as much around it as there can be: 844 x 528 of the scene. */
export const NEAR = 1;

export type SceneProps = { /** Its page is the one shown. */ playing: boolean };

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** `width`: of the scene, whose height is 10/16 of it. Nothing in it can be reached. */
export function Stage({ camera = WHOLE, width = 960, className, children }: { camera?: Camera; width?: number; className?: string; children: ReactNode }) {
  const height = (width * 10) / 16, scale = camera.scale < 0 ? SEEN.width / width : Math.max(camera.scale, (SEEN.width - 2 * AIR) / width);
  const keep = (at: number, seen: number, whole: number) => (whole * scale <= seen ? (seen - whole * scale) / 2 : Math.min(0, Math.max(seen - whole * scale, seen / 2 - at * scale)));
  return (
    <div inert aria-hidden className="absolute inset-0 overflow-clip">
      <div className={cn("first-camera absolute top-0 left-0 flex origin-top-left overflow-clip rounded-xl bg-background text-foreground shadow-[0_0_0_1px_light-dark(rgb(16_18_26/0.12),rgb(255_255_255/0.16)),0_16px_40px_-12px_rgb(16_18_26/0.3)]", className)}
        style={{ width, height, transform: `translate(${keep(camera.x, SEEN.width, width)}px, ${keep(camera.y, SEEN.height, height)}px) scale(${scale})` }}>
        {children}
      </div>
    </div>
  );
}

/** How many of the steps have been: `steps` are the waits before each, in ms. From the start each time the page opens, and all of them with less motion. */
export function useFilm(steps: readonly number[], playing: boolean): number {
  const [film, setFilm] = useState({ playing: false, at: 0 }), times = steps.join();
  if (film.playing !== playing) setFilm({ playing, at: !playing ? film.at : calm() ? steps.length : 0 });
  useEffect(() => {
    if (!playing || calm()) return;
    let sum = 0;
    const timers = times.split(",").map((ms, i) => setTimeout(() => setFilm({ playing: true, at: i + 1 }), (sum += Number(ms))));
    return () => timers.forEach(clearTimeout);
  }, [playing, times]);
  return film.at;
}

/** The text as far as it is typed. Empty until `on`, whole with less motion. */
export function useTyped(text: string, on: boolean, ms = 38): string {
  const [typed, setTyped] = useState({ on: false, n: 0 });
  if (typed.on !== on) setTyped({ on, n: on && calm() ? text.length : 0 });
  useEffect(() => {
    if (!on || calm()) return;
    const timer = setInterval(() => setTyped((t) => (t.n < text.length ? { ...t, n: t.n + 1 } : t)), ms);
    return () => clearInterval(timer);
  }, [on, text, ms]);
  return text.slice(0, typed.n);
}

/** A pointer whose tip is at `x`, `y` of the scene. It glides there. `mate`: the mate's own, not the person's. */
export const Pointer = ({ x, y, press, mate, hidden }: { x: number; y: number; press?: boolean; mate?: boolean; hidden?: boolean }) => (
  <div aria-hidden className={cn("first-pointer pointer-events-none absolute top-0 left-0 z-50", hidden && "opacity-0")} style={{ transform: `translate(${x - 2}px, ${y - 1}px)` }}>
    <svg width="20" height="22" viewBox="0 0 16 18" className={cn("origin-top-left transition-transform duration-150", press && "scale-80")}>
      <path d="M1.5 1.2v13.2l3.6-3.2 2.4 5.2 2.4-1.1-2.4-5.1h4.9z" fill={mate ? "#4f9fc4" : "#10121a"} stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  </div>
);
