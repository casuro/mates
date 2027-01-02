// The drawings are Lucide's (ISC). Most movements are Lucide Animated's (MIT, github.com/pqoqubbw/icons), the rest are
// made to go with them. See THIRD_PARTY_NOTICES.md.
import { createElement, useEffect, useRef, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { LazyMotion, useAnimation, type TargetAndTransition, type Transition } from "motion/react";
import * as m from "motion/react-m";
import * as lucide from "lucide-react";

export type IconProps = { size?: number; strokeWidth?: number; className?: string };
export type Icon = ComponentType<IconProps>;

/** Around the app: what moves the icons comes in after the first drawing. */
export function IconMotion({ children }: { children: ReactNode }) {
  return <LazyMotion strict features={() => import("./icon-motion").then((x) => x.default)}>{children}</LazyMotion>;
}

type Part = [tag: "path" | "rect" | "circle" | "line" | "polygon", at: Record<string, string | number>, move?: Move] | [tag: "g", parts: Part[], move: Move];
type Move = { to: TargetAndTransition; how?: Transition; style?: CSSProperties };

/** What is pressed: the icon moves when any of it is pointed at, or reached with the keyboard. */
const PRESSED = "button, a, label, [role=tab], [role=option], [role^=menuitem]";
const still = window.matchMedia("(prefers-reduced-motion: reduce)");

/** An icon that moves once when its button or row is pointed at, and then rests. `whole` moves all of it. */
function moving(parts: Part[], whole?: Move): Icon {
  return function MovingIcon({ size = 16, strokeWidth = 2, className }) {
    const controls = useAnimation(), svg = useRef<SVGSVGElement>(null);
    useEffect(() => {
      const on = svg.current?.closest<HTMLElement>(PRESSED);
      if (!on) return;
      const go = () => { if (!still.matches && !on.matches(":disabled")) void controls.start("move"); };
      const rest = () => { if (!still.matches) void controls.start("rest"); };
      const reached = () => { if (on.matches(":focus-visible")) go(); };
      on.addEventListener("pointerenter", go); on.addEventListener("pointerleave", rest);
      on.addEventListener("focus", reached); on.addEventListener("blur", rest);
      return () => { on.removeEventListener("pointerenter", go); on.removeEventListener("pointerleave", rest); on.removeEventListener("focus", reached); on.removeEventListener("blur", rest); };
    }, [controls]);
    return (
      <m.svg ref={svg} aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 overflow-visible ${className ?? ""}`} {...(whole && { animate: controls, ...moved(whole) })}>
        {parts.map((p, i) => draw(p, i, controls))}
      </m.svg>
    );
  };
}

/** Back to where each moved thing was, the same way it went. */
function moved({ to, how, style }: Move) {
  const rest = Object.fromEntries(Object.keys(to).map((k) => [k, k === "opacity" || k === "pathLength" || k === "scale" || k === "scaleX" || k === "scaleY" ? 1 : 0]));
  return { variants: { rest: { ...rest, transition: { duration: 0.2 } }, move: { ...to, transition: how ?? { duration: 0.5, ease: "easeInOut" } } }, style };
}

function draw(part: Part, key: number, controls: ReturnType<typeof useAnimation>): ReactNode {
  if (part[0] === "g") return <m.g key={key} animate={controls} {...moved(part[2])}>{part[1].map((p, i) => draw(p, i, controls))}</m.g>;
  const [tag, at, move] = part;
  return move ? createElement(m[tag] as ComponentType<Record<string, unknown>>, { key, ...at, animate: controls, ...moved(move) }) : createElement(tag, { key, ...at });
}

const spring = (stiffness: number, damping: number): Transition => ({ type: "spring", stiffness, damping });
const nudge = { times: [0, 0.4, 1], duration: 0.5 };
const drawn: Move = { to: { pathLength: [0, 1], opacity: [0, 1] }, how: { duration: 0.4, opacity: { duration: 0.1 } } };
const box = { width: 18, height: 18, x: 3, y: 3, rx: 2 };

export const Search = moving([["circle", { cx: 11, cy: 11, r: 8 }], ["path", { d: "m21 21-4.3-4.3" }]], { to: { x: [0, 0, -3, 0], y: [0, -4, 0, 0] }, how: { duration: 0.7 } });
export const Hand = moving([["path", { d: "M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2" }], ["path", { d: "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2" }], ["path", { d: "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8" }], ["path", { d: "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" }]], { to: { rotate: [0, -15, 10, -5, 0] }, how: { duration: 0.7, ease: "easeInOut" }, style: { transformOrigin: "50% 90%" } });
/** The approval modes, beside Hand. */
export const ShieldCheck = moving([["path", { d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" }], ["path", { d: "m9 12 2 2 4-4" }, drawn]]);
export const ShieldAlert = moving([["path", { d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" }], ["path", { d: "M12 8v4" }, drawn], ["path", { d: "M12 16h.01" }]]);
export const FilePen = moving([["path", { d: "m18 5-2.414-2.414A2 2 0 0 0 14.172 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2" }], ["path", { d: "M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" }, { to: { x: [0, -1.5, 1, 0], y: [0, 1.5, -0.5, 0] } }], ["path", { d: "M8 18h1" }]]);
export const Reply = moving([["path", { d: "M20 18v-2a4 4 0 0 0-4-4H4" }], ["path", { d: "m9 17-5-5 5-5" }]], { to: { x: [0, -2, 0] }, how: nudge });
export const Mic = moving([["path", { d: "M12 19v3" }], ["path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }], ["rect", { x: 9, y: 2, width: 6, height: 13, rx: 3 }, { to: { y: [0, -2.5, 0] } }]]);
/** Activity. */
export const Bell = moving([["path", { d: "M10.268 21a2 2 0 0 0 3.464 0" }], ["path", { d: "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" }]], { to: { rotate: [0, -10, 10, -10, 0] }, how: { duration: 0.5, ease: "easeInOut" } });
/** Wingmate, our own drawing. */
export const Wing = moving([["path", { d: "M3.38 3.38C3.95 2.81 4.73 2.95 5.59 3.38C9.61 5.48 14.17 6.76 19.31 7.05C21.12 7.15 21.66 9.11 20.02 9.9C17.77 10.93 15.39 11.82 13.6 13.6C11.82 15.39 10.93 17.77 9.9 20.02C9.11 21.66 7.15 21.12 7.05 19.31C6.76 14.17 5.48 9.61 3.38 5.59C2.95 4.73 2.81 3.95 3.38 3.38Z" }]], { to: { x: [0, -2, 0], y: [0, -2, 0] }, how: nudge });
/** Routines. */
export const CalendarClock = moving([["path", { d: "M16 2v3" }], ["path", { d: "M21 8.936V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.935" }], ["path", { d: "M3 9h9.873" }], ["path", { d: "M8 2v3" }], ["circle", { cx: 17, cy: 17, r: 5 }], ["path", { d: "M17 15.5v1.7l1 .625" }, { to: { rotate: 360 }, how: { duration: 0.6, ease: [0.4, 0, 0.2, 1] } }]]);
export const Plus = moving([["path", { d: "M5 12h14" }], ["path", { d: "M12 5v14" }]], { to: { scale: [1, 1.2, 1] }, how: { duration: 0.35, ease: "easeInOut" } }); // never turned: on the way it would look like a close mark
export const Settings = moving([["path", { d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" }], ["circle", { cx: 12, cy: 12, r: 3 }]], { to: { rotate: 180 }, how: spring(50, 12) });
export const Home = moving([["path", { d: "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }], ["path", { d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" }, { ...drawn, how: { duration: 0.6, opacity: { duration: 0.2 } } }]]);
export const Server = moving([["g", [["rect", { width: 20, height: 8, x: 2, y: 2, rx: 2 }], ["line", { x1: 6, x2: 10, y1: 6, y2: 6 }]], { to: { y: [0, 1.5, 0] } }], ["g", [["rect", { width: 20, height: 8, x: 2, y: 14, rx: 2 }], ["line", { x1: 6, x2: 10, y1: 18, y2: 18 }]], { to: { y: [0, -1.5, 0] } }]]);
export const Laptop = moving([["path", { d: "M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z" }], ["path", { d: "M20.054 15.987H3.946" }]], { to: { y: [0, -1.5, 0] } });
export const Cloud = moving([["path", { d: "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9" }]], { to: { x: [0, 1.5, -1.5, 0] }, how: { duration: 0.7, ease: "easeInOut" } });
/** A mate that lives on both sides. */
export const Dynamic = moving([["g", [["path", { d: "M8 3 4 7l4 4" }], ["path", { d: "M4 7h16" }]], { to: { x: [0, -2, 0] }, how: nudge }], ["g", [["path", { d: "m16 21 4-4-4-4" }], ["path", { d: "M20 17H4" }]], { to: { x: [0, 2, 0] }, how: nudge }]]);
export const LayoutTemplate = moving([["rect", { width: 18, height: 7, x: 3, y: 3, rx: 1 }, { to: { y: [0, -1.5, 0] } }], ["rect", { width: 9, height: 7, x: 3, y: 14, rx: 1 }, { to: { x: [0, -1.5, 0] } }], ["rect", { width: 5, height: 7, x: 16, y: 14, rx: 1 }, { to: { x: [0, 1.5, 0] } }]]);
export const Folder = moving([["path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" }]], { to: { rotate: [0, -8, 6, -4, 0] }, how: { duration: 0.6, ease: "easeInOut" } });
export const SquarePen = moving([["path", { d: "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" }], ["path", { d: "M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" }, { to: { x: [0, -1, 1.5, 0], y: [0, 1.5, -1, 0] } }]]);
export const Pencil = moving([["path", { d: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" }], ["path", { d: "m15 5 4 4" }]], { to: { x: [0, -1, 1.5, 0], y: [0, 1.5, -1, 0] } });
/** The two side panels: Orca's own drawing (MIT), its filled side widening for a moment. */
const side = (d: string, edge: string): Part[] => [["rect", { x: 2.25, y: 5.25, width: 19.5, height: 13.5, rx: 3.3, strokeWidth: 2.1 }], ["path", { d, fill: "currentColor", stroke: "none" }, { to: { scaleX: [1, 1.35, 1] }, how: nudge, style: { transformOrigin: `${edge} 50%` } }]];
export const PanelLeft = moving(side("M5.55 5.25H9V18.75H5.55A3.3 3.3 0 0 1 2.25 15.45V8.55A3.3 3.3 0 0 1 5.55 5.25Z", "0%"));
export const PanelRight = moving(side("M18.45 5.25H15V18.75H18.45A3.3 3.3 0 0 0 21.75 15.45V8.55A3.3 3.3 0 0 0 18.45 5.25Z", "100%"));
export const Kanban = moving([["rect", box], ["path", { d: "M8 7v7" }, { to: { y: [0, 2, 0] }, how: nudge }], ["path", { d: "M12 7v4" }, { to: { y: [0, 4, 0] }, how: nudge }], ["path", { d: "M16 7v9" }, { to: { y: [0, 1, 0] }, how: nudge }]]);
/** What Wingmate can teach. */
export const Lesson = moving([["path", { d: "M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" }, { to: { y: [0, -1.5, 0] }, how: nudge }], ["path", { d: "M22 10v6" }, { to: { y: [0, 1.5, 0] }, how: nudge }], ["path", { d: "M6 12.5V16a6 3 0 0 0 12 0v-3.5" }]]);
export const Share = moving([["g", [["path", { d: "M12 2v13" }], ["path", { d: "m16 6-4-4-4 4" }]], { to: { y: [0, -2, 0] }, how: nudge }], ["path", { d: "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" }]]);
export const Columns = moving([["rect", box], ["path", { d: "M12 3v18" }, { to: { x: [0, 2, 0] }, how: nudge }]]);
export const Rows = moving([["rect", box], ["path", { d: "M3 12h18" }, { to: { y: [0, 2, 0] }, how: nudge }]]);
export const AppWindow = moving([["rect", { x: 2, y: 4, width: 20, height: 16, rx: 2 }], ["path", { d: "M14 4v4" }], ["path", { d: "M18 4v4" }], ["path", { d: "M2 8h20" }, drawn]]);
/** A mate's computer. */
export const Monitor = moving([["rect", { x: 2, y: 3, width: 20, height: 14, rx: 2 }, { to: { y: [0, -1.5, 0] } }], ["line", { x1: 8, x2: 16, y1: 21, y2: 21 }], ["line", { x1: 12, x2: 12, y1: 17, y2: 21 }]]);
export const Phone = moving([["path", { d: "M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" }]], { to: { rotate: [0, -12, 10, -8, 5, 0] }, how: { duration: 0.6, ease: "easeInOut" } });
export const Maximize = moving([["path", { d: "M15 3h6v6m0-6-7 7" }, { to: { x: [0, 1.5, 0], y: [0, -1.5, 0] } }], ["path", { d: "m3 21 7-7M9 21H3v-6" }, { to: { x: [0, -1.5, 0], y: [0, 1.5, 0] } }]]);
export const Minimize = moving([["path", { d: "m14 10 7-7M20 10h-6V4" }, { to: { x: [0, -1.5, 0], y: [0, 1.5, 0] } }], ["path", { d: "m3 21 7-7M4 14h6v6" }, { to: { x: [0, 1.5, 0], y: [0, -1.5, 0] } }]]);
export const X = moving([["path", { d: "M18 6 6 18" }, drawn], ["path", { d: "m6 6 12 12" }, { ...drawn, how: { duration: 0.3, delay: 0.1 } }]]);
export const ArrowUp = moving([["path", { d: "m5 12 7-7 7 7" }], ["path", { d: "M12 19V5" }]], { to: { y: [0, 2, 0] }, how: { duration: 0.4 } });
export const ArrowLeft = moving([["path", { d: "m12 19-7-7 7-7" }], ["path", { d: "M19 12H5" }]], { to: { x: [0, 2, 0] }, how: { duration: 0.4 } });
export const ArrowRight = moving([["path", { d: "M5 12h14" }], ["path", { d: "m12 5 7 7-7 7" }]], { to: { x: [0, -2, 0] }, how: { duration: 0.4 } });
export const ArrowUpRight = moving([["path", { d: "M7 7h10v10" }], ["path", { d: "M7 17 17 7" }]], { to: { x: [0, 1.5, 0], y: [0, -1.5, 0] }, how: { duration: 0.4 } });
export const ChevronDown = moving([["path", { d: "m6 9 6 6 6-6" }, { to: { y: [0, 2, 0] }, how: nudge }]]);
export const Volume = moving([["path", { d: "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" }], ["path", { d: "M16 9a5 5 0 0 1 0 6" }, { to: { x: [0, 1, 0] }, how: nudge }], ["path", { d: "M19.364 18.364a9 9 0 0 0 0-12.728" }, { to: { x: [0, 2, 0] }, how: nudge }]]);
export const Copy = moving([["rect", { width: 14, height: 14, x: 8, y: 8, rx: 2 }, { to: { x: [0, -1.5, 0], y: [0, -1.5, 0] } }], ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }, { to: { x: [0, 1.5, 0], y: [0, 1.5, 0] } }]]);
export const Refresh = moving([["path", { d: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" }], ["path", { d: "M21 3v5h-5" }]], { to: { rotate: 50 }, how: spring(250, 25) });
export const Play = moving([["polygon", { points: "6 3 20 12 6 21 6 3" }, { to: { x: [0, -1, 2, 0], rotate: [0, -10, 0, 0] }, how: { duration: 0.5, times: [0, 0.2, 0.5, 1] } }]]);
export const Pause = moving([["rect", { width: 4, height: 16, x: 6, y: 4, rx: 1 }, { to: { y: [0, 2, 0, 0] } }], ["rect", { width: 4, height: 16, x: 14, y: 4, rx: 1 }, { to: { y: [0, 0, 2, 0] } }]]);
export const Trash = moving([["g", [["path", { d: "M3 6h18" }], ["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }]], { to: { y: -1.5 }, how: spring(500, 30) }], ["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }], ["line", { x1: 10, x2: 10, y1: 11, y2: 17 }], ["line", { x1: 14, x2: 14, y1: 11, y2: 17 }]]);
export const Eraser = moving([["path", { d: "M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21" }], ["path", { d: "m5.082 11.09 8.828 8.828" }]], { to: { x: [0, -1.5, 1.5, 0] } });
export const Moon = moving([["path", { d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" }]], { to: { rotate: [0, -10, 10, -5, 0] }, how: { duration: 0.7, ease: "easeInOut" } });
export const Sun = moving([["circle", { cx: 12, cy: 12, r: 4 }], ["path", { d: "M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77" }]], { to: { rotate: 45 }, how: spring(100, 15) });

// These stay still: they say something, and are not pressed.
const plain = (I: typeof lucide.Check): Icon => function PlainIcon({ size = 16, strokeWidth = 2, className }) { return <I size={size} strokeWidth={strokeWidth} className={`shrink-0 ${className ?? ""}`} />; };
export const Check = plain(lucide.Check), CircleCheck = plain(lucide.CircleCheck), CircleAlert = plain(lucide.CircleAlert), CircleHelp = plain(lucide.CircleQuestionMark), Clock = plain(lucide.Clock), Ellipsis = plain(lucide.Ellipsis);
export const Globe = plain(lucide.Globe), Mail = plain(lucide.Mail), Calendar = plain(lucide.Calendar), FileText = plain(lucide.FileText), StillSearch = plain(lucide.Search), StillPen = plain(lucide.SquarePen), StillRoutine = plain(lucide.CalendarClock), StillLaptop = plain(lucide.Laptop);
export const Plug = plain(lucide.Unplug), Link = plain(lucide.Link), Unlink = plain(lucide.Unlink);
export const Bold = plain(lucide.Bold), Code = plain(lucide.Code), Heading = plain(lucide.Heading), ListBullets = plain(lucide.List), ListNumbers = plain(lucide.ListOrdered);
export const ChevronRight = plain(lucide.ChevronRight), ChevronUp = plain(lucide.ChevronUp), ArrowDown = plain(lucide.ArrowDown);
export const PhoneIncoming = plain(lucide.PhoneIncoming), PhoneOutgoing = plain(lucide.PhoneOutgoing), PhoneOff = plain(lucide.PhoneOff), MicOff = plain(lucide.MicOff), Verified = plain(lucide.BadgeCheck), Pin = plain(lucide.RectangleEllipsis), Card = plain(lucide.CreditCard);
/** The working ring: given `animate-spin` where it is used. */
// Settings' own pages (settings/pages.ts).
export const Sliders = plain(lucide.SlidersHorizontal), Gauge = plain(lucide.Gauge), Chart = plain(lucide.ChartLine), Bars = plain(lucide.ChartColumn), Box = plain(lucide.Box), Zap = plain(lucide.Zap), Building = plain(lucide.Building2), Users = plain(lucide.Users), Bot = plain(lucide.Bot), Key = plain(lucide.KeyRound), Lock = plain(lucide.LockKeyhole), TypeText = plain(lucide.Type), ImageIcon = plain(lucide.Image), FileIcon = plain(lucide.File), Sound = plain(lucide.AudioLines), Upload = plain(lucide.Upload), Download = plain(lucide.Download), Eye = plain(lucide.Eye), Archive = plain(lucide.Archive), CloudOff = plain(lucide.CloudOff), Inbox = plain(lucide.Inbox);
export const Loader = plain(lucide.LoaderCircle), Command = plain(lucide.Command), Return = plain(lucide.CornerDownLeft), Sparkles = plain(lucide.Sparkles);
export const Settings2 = plain(lucide.Settings2), Memory = plain(lucide.MemoryStick), Cpu = plain(lucide.Cpu);
export const GitBranch = plain(lucide.GitBranch);
export function Stop({ size = 14, className }: IconProps) { return <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className}><rect x="4" y="4" width="16" height="16" rx="3" /></svg>; }

/** Two z's, asleep: what cannot be reached now. Drawn for the edge of a picture, where a word has no room. */
export function Asleep({ size = 14, className }: IconProps) {
  return <svg aria-hidden width={size} height={size * 6 / 7} viewBox="0 0 14 12" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M1 5h5.5L1 11h5.5M9 1h4L9 5.5h4" /></svg>;
}
