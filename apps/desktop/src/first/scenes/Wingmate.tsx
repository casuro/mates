import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { BarView } from "../../BarView";
import { cn } from "../../lib";
import type { BarApi, BarState } from "../../types";
import { FULL, Pointer, Stage, useFilm, useTyped, type SceneProps } from "../stage";

// A Mac with a notch, someone else's app on its desktop, and Wingmate over it: its bar (BarView.tsx), and its pointer and words, which are
// drawn by the program behind it. Those two are redrawn here from native/mac/Sources/FreefallClient/UI (BuddyViews, Flight, Theme.swift).
// The desktop picture is this Mac's own (electron/wallpaper.cjs). Everything else of the system is drawn here, and nothing of it is Apple's artwork.

/** The notch, and how much larger than on a Mac all of the bar is: the screen it is on is smaller. */
const NOTCH = { width: 125, height: 25 }, LARGER = 1.2, ASKED = "Which one is cheapest?", SAID = "Nordpack, at $1,120.";
const SUPPLIERS = [["Boxline", "3 days", "$1,360"], ["Packwell", "2 days", "$1,290"], ["Kartonia", "5 days", "$1,345"], ["Nordpack", "2 days", "$1,120"], ["Papera", "4 days", "$1,410"], ["Foldwise", "3 days", "$1,275"]];
/** The window of that app, and where in it is pointed at: in the row of the cheapest, between its words, so that what is said lies on none. */
const APP = { left: 72, top: 86, width: 700, side: 164, title: 52, head: 36, row: 42 }, ROW = { x: APP.left + APP.side + 246, y: APP.top + APP.title + APP.head + APP.row * 3.5 - 14 };
/** The person's own pointer, and Wingmate's beside it (Theme.Buddy.restOffset). */
const MINE = { x: 606, y: 364 }, BESIDE = { x: MINE.x + 24, y: MINE.y + 20 };

/** It listens, two parts of what is asked, it is heard, it looks, goes there, says it, is done. */
const FILM = [1100, 1000, 500, 800, 1200, 620, 1200] as const;
const bar = (at: number): BarState | null => {
  const is = (phase: BarState["phase"], text = ""): BarState => ({ on: true, live: true, phase, text, notch: NOTCH });
  return at < 1 ? null : at < 2 ? is("listening") : at < 3 ? is("listening", "Which one") : at < 4 ? is("listening", ASKED) : at < 7 ? is("working", ASKED) : is("done");
};

const LOUD = [0.35, 0.8, 0.55, 0.95, 0.4, 0.7, 0.25, 0.85];
/** Of a voice nobody hears. */
const onLevel: BarApi["onLevel"] = (cb) => { let n = 0; const t = setInterval(() => cb(LOUD[n++ % LOUD.length]), 110); return () => clearInterval(t); };
const nothing = () => {}, still = async () => {};

export default function Wingmate({ playing }: SceneProps) {
  const at = useFilm(FILM, playing), said = useTyped(SAID, at >= 6, 22);
  return (
    <Stage camera={FULL} width={844}>
      <div className="absolute inset-0 overflow-hidden [font-family:-apple-system,system-ui,sans-serif] text-[14px] leading-5 text-[light-dark(#1d1d1f,#f2f2f4)]">
        <Desktop />
        <MenuBar />
        <Suppliers />
        <Dock />
        <Buddy listens={at >= 1 && at < 4} thinks={at === 4} there={at >= 1} goes={at >= 5} speaks={at >= 6} />
        {at >= 6 && <p style={{ left: ROW.x + 13 - 17 * LARGER, top: ROW.y + 15 - 17 * LARGER, borderRadius: 18 * LARGER, padding: `${8 * LARGER}px ${14 * LARGER}px`, fontSize: 14 * LARGER, lineHeight: `${18 * LARGER}px` }} className="appear absolute z-20 bg-[light-dark(#fdfdfd,#34363c)] whitespace-nowrap text-[light-dark(#1c1c1e,#f2f2f4)] opacity-97 shadow-[0_4px_24px_rgb(0_0_0/0.2)]">{said}<span className="opacity-0">{SAID.slice(said.length)}</span></p>}
        <Pointer {...MINE} />
      </div>
      <div style={{ zoom: LARGER }} className="absolute inset-0">
        <span style={NOTCH} className="absolute top-0 left-1/2 -translate-x-1/2 rounded-b-[8px] bg-black" />
        <BarView state={bar(at)} onLevel={onLevel} onStop={nothing} onAllow={nothing} onAnswer={nothing} onMove={still} />
      </div>
    </Stage>
  );
}

let mine: Promise<string | null> | undefined;
/** The picture of this Mac, over one that is painted: it is there from the start, and stays where there is no other. */
function Desktop() {
  const [picture, setPicture] = useState<string | null>(null), [seen, setSeen] = useState(false);
  useEffect(() => { let here = true; void (mine ??= window.api.wallpaper().catch(() => null)).then((p) => { if (here) setPicture(p); }); return () => { here = false; }; }, []);
  return (
    <div className="absolute inset-0 bg-[radial-gradient(90%_80%_at_85%_0%,#4d6bff,transparent_70%),radial-gradient(80%_60%_at_10%_35%,#f2826b,transparent_70%),radial-gradient(110%_70%_at_30%_110%,#6fae5a,transparent_75%),linear-gradient(#a7a0f5,#2f6b4c)]">
      {picture && <img src={picture} alt="" draggable={false} onLoad={() => setSeen(true)} className={cn("size-full object-cover transition-opacity duration-300", !seen && "opacity-0")} />}
    </div>
  );
}

const MENUS = ["File", "Edit", "View", "Window", "Help"];
const MenuBar = () => (
  <div className="absolute inset-x-0 top-0 flex h-[30px] items-center gap-4 bg-black/12 px-4 text-[13px] text-white [text-shadow:0_0_3px_rgb(0_0_0/0.25)]">
    <b className="font-semibold">Tables</b>{MENUS.map((m) => <span key={m}>{m}</span>)}
    <svg width="24" height="12" viewBox="0 0 24 12" className="ml-auto" fill="none"><rect x="0.6" y="0.6" width="19.8" height="10.8" rx="3" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.2" /><rect x="2.4" y="2.4" width="13" height="7.2" rx="1.6" fill="currentColor" /><path d="M22 4v4c.9-.3 1.4-1.1 1.4-2S22.9 4.3 22 4z" fill="currentColor" fillOpacity="0.6" /></svg>
    <svg width="17" height="13" viewBox="0 0 17 13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M1.3 4.7a10.3 10.3 0 0 1 14.4 0M3.9 7.4a6.6 6.6 0 0 1 9.2 0M6.6 10a2.8 2.8 0 0 1 3.8 0" /></svg>
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="5.9" cy="5.9" r="4.4" /><path d="M9.3 9.3 12.6 12.6" /></svg>
    <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="0.7" y="0.7" width="14.6" height="5.4" rx="2.7" /><circle cx="12.4" cy="3.4" r="1.3" fill="currentColor" /><rect x="0.7" y="7.9" width="14.6" height="5.4" rx="2.7" /><circle cx="3.6" cy="10.6" r="1.3" fill="currentColor" /></svg>
    <span className="tabular-nums">Tue Jan 6</span><span className="-ml-2 tabular-nums">9:41 AM</span>
  </div>
);

const TOOL = { width: 18, height: 18, viewBox: "0 0 18 18", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" } as const;
const LISTS = ["Suppliers", "Orders", "Stock", "Invoices"];
function Suppliers() {
  const line = "grid grid-cols-[150px_1fr_auto] items-center px-5";
  return (
    <div style={{ left: APP.left, top: APP.top, width: APP.width }} className="absolute flex overflow-hidden rounded-[14px] after:absolute after:inset-0 after:rounded-[14px] after:shadow-[inset_0_0_0_0.5px_light-dark(transparent,rgb(255_255_255/0.22))] bg-[light-dark(#fff,#1e1f22)] text-[15px] shadow-[0_0_0_0.5px_rgb(0_0_0/0.35),0_26px_64px_-8px_rgb(0_0_0/0.55)]">
      <div style={{ width: APP.side }} className="shrink-0 bg-[light-dark(#eef0f3,#2a2c31)] px-2.5">
        <div style={{ height: APP.title }} className="flex items-center gap-2 px-1.5">{["#ff5f57", "#febc2e", "#28c840"].map((c) => <span key={c} style={{ background: c }} className="size-3 rounded-full shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.18)]" />)}</div>
        {LISTS.map((l, i) => <div key={l} className={cn("flex h-8 items-center rounded-lg px-2.5", !i && "bg-[light-dark(#dadee4,#41444b)] font-medium")}>{l}</div>)}
      </div>
      <div className="min-w-0 flex-1">
        <div style={{ height: APP.title }} className="flex items-center gap-4 pr-4 pl-5 text-[light-dark(#5b5d63,#b4b6bc)]">
          <b className="mr-auto text-[16px] font-semibold text-[light-dark(#1d1d1f,#f2f2f4)]">Suppliers</b>
          <svg {...TOOL}><path d="M9 3v12M3 9h12" /></svg><svg {...TOOL}><path d="M2.5 5h13M5 9h8M7.5 13h3" /></svg>
          <span className="flex h-7 w-40 items-center gap-1.5 rounded-lg bg-[light-dark(#eeeff2,#303237)] px-2 text-[13px]"><svg {...TOOL} width="14" height="14"><circle cx="7.8" cy="7.8" r="5" /><path d="m11.6 11.6 4 4" /></svg>Search</span>
        </div>
        <div style={{ height: APP.head }} className={`${line} border-b border-[light-dark(#e6e6e8,#36373b)] text-[13px] text-[light-dark(#6e6e73,#a1a1a6)]`}><span>Name</span><span>Delivery</span><span>A month</span></div>
        {SUPPLIERS.map((cells, i) => <div key={cells[0]} style={{ height: APP.row }} className={`${line} tabular-nums ${i % 2 ? "bg-[light-dark(#f5f5f7,#26272b)]" : ""}`}>{cells.map((c) => <span key={c}>{c}</span>)}</div>)}
      </div>
    </div>
  );
}

/** Ordinary apps of nobody: a tile of one colour and a plain sign on it. */
const DOCK: [from: string, to: string, sign: ReactNode][] = [
  ["#6cb8ff", "#2b7de9", <path key="f" d="M9 14.5a2 2 0 0 1 2-2h5l2.5 2.5H29a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2z" fill="#fff" />],
  ["#ffffff", "#e3e8ef", <g key="w" fill="none" stroke="#2b7de9" strokeWidth="2"><circle cx="20" cy="20" r="10" /><path d="M10 20h20M20 10c-7 6-7 14 0 20M20 10c7 6 7 14 0 20" /></g>],
  ["#58c7f3", "#1f86d6", <g key="m"><rect x="9" y="12.5" width="22" height="15" rx="2.5" fill="#fff" /><path d="m10.5 14.5 9.5 7 9.5-7" fill="none" stroke="#1f86d6" strokeWidth="1.8" /></g>],
  ["#7ee08a", "#2fae4e", <path key="c" d="M20 10.5c-6 0-10.5 3.7-10.5 8.4 0 2.7 1.5 5 3.9 6.5L12.5 29.5l4.9-2.5c.8.2 1.7.2 2.6.2 6 0 10.5-3.7 10.5-8.3S26 10.5 20 10.5z" fill="#fff" />],
  ["#ffffff", "#eceff3", <g key="d"><path d="M9 15a4 4 0 0 1 4-4h14a4 4 0 0 1 4 4v1.5H9z" fill="#e4574c" /><text x="20" y="28.5" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="#2a2d33">6</text></g>],
  ["#ffd968", "#f5b21f", <path key="n" d="M12 13h16M12 18h16M12 23h16M12 28h9" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />],
  ["#4ccf9b", "#168a63", <g key="t" fill="#fff"><rect x="10" y="11" width="20" height="4.5" rx="1.2" /><rect x="10" y="17.5" width="9" height="4.5" rx="1.2" /><rect x="21" y="17.5" width="9" height="4.5" rx="1.2" /><rect x="10" y="24" width="9" height="4.5" rx="1.2" /><rect x="21" y="24" width="9" height="4.5" rx="1.2" /></g>],
  ["#ff8aa0", "#e8405f", <path key="s" d="M16.5 27V13.5l11-2.2v13.2M16.5 27a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0zM27.5 24.5a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0z" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinejoin="round" />],
  ["#a5adba", "#6b7482", <g key="g" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round"><path d="M10 15h12M28 15h2M10 25h2M18 25h12" /><circle cx="25" cy="15" r="2.8" /><circle cx="15" cy="25" r="2.8" /></g>],
  ["#f7f9fb", "#cfd6df", <path key="b" d="M12.5 13.5h15M17.5 13v-2h5v2M14 13.5l1.2 15.5h9.6L26 13.5M18 18l.4 7M22 18l-.4 7" fill="none" stroke="#6b7482" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />],
];
const Dock = () => (
  <div className="absolute bottom-2 left-1/2 flex -translate-x-1/2 gap-2 rounded-[18px] bg-[light-dark(rgb(255_255_255/0.32),rgb(30_32_36/0.45))] p-2 shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.35),0_8px_24px_rgb(0_0_0/0.18)] backdrop-blur-xl">
    {DOCK.map(([from, to, sign], i) => <Fragment key={from + to}>{i === DOCK.length - 1 && <span className="my-1 w-px bg-[light-dark(rgb(0_0_0/0.2),rgb(255_255_255/0.25))]" />}<svg width="42" height="42" viewBox="0 0 40 40" style={{ background: `linear-gradient(${from}, ${to})` }} className="rounded-[10px] shadow-[0_1px_3px_rgb(0_0_0/0.25)]">{sign}</svg></Fragment>)}
  </div>
);

const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2), calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const WAY = (() => {
  const dx = ROW.x - BESIDE.x, dy = ROW.y - BESIDE.y, far = Math.hypot(dx, dy), up = Math.sign(dx) || 1, lift = Math.min(far * 0.22, 110);
  return { dx, dy, bend: { x: BESIDE.x + dx / 2 + (up * dy * lift) / far, y: BESIDE.y + dy / 2 - (up * dx * lift) / far }, ms: 520 };
})();
/** Where it is on its way, over an arc, turned towards where it goes. */
function onWay(u: number) {
  const e = ease(u), a = (1 - e) ** 2, b = 2 * (1 - e) * e, c = e * e, tx = 2 * (1 - e) * (WAY.bend.x - BESIDE.x) + 2 * e * (ROW.x - WAY.bend.x), ty = 2 * (1 - e) * (WAY.bend.y - BESIDE.y) + 2 * e * (ROW.y - WAY.bend.y), w = Math.sin(Math.PI * u);
  const angle = ((Math.atan2(ty, tx) * 180) / Math.PI + 135 + 540) % 360 - 180;
  return { x: a * BESIDE.x + b * WAY.bend.x + c * ROW.x, y: a * BESIDE.y + b * WAY.bend.y + c * ROW.y, tilt: Math.max(-40, Math.min(40, angle * w)), scale: 1 + 0.12 * w };
}

/** Wingmate's pointer: beside the person's, then at the row, where it makes room for its words. */
function Buddy({ listens, thinks, there, goes, speaks }: { listens: boolean; thinks: boolean; there: boolean; goes: boolean; speaks: boolean }) {
  const [way, setWay] = useState({ goes: false, part: 0 }), id = useId(), { part } = way;
  if (way.goes !== goes) setWay({ goes, part: goes && calm() ? 1 : 0 });
  useEffect(() => {
    if (!goes || calm()) return;
    let frame = 0, from = 0;
    const step = (now: number) => { from ||= now; const u = Math.min(1, (now - from) / WAY.ms); setWay({ goes: true, part: u }); if (u < 1) frame = requestAnimationFrame(step); };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [goes]);
  const { x, y, tilt, scale } = onWay(part), trail = part > 0 && part < 1 ? Array.from({ length: 12 }, (_, i) => ({ u: part - ((i + 1) * 22) / WAY.ms, k: i / 11 })).filter((d) => d.u > 0) : [];
  return (
    <>
      {trail.map(({ u, k }) => { const p = onWay(u), size = 7 - 6 * k; return <span key={k} style={{ left: p.x - size / 2, top: p.y - size / 2, width: size, height: size, opacity: 0.45 * (1 - k) }} className="absolute rounded-full bg-[light-dark(#1676d8,#3a8fe6)]" />; })}
      <svg width={28} height={28} viewBox="0 0 28 28" style={{ left: x - 3, top: y - 3, transform: `rotate(${tilt}deg) scale(${scale})`, transformOrigin: "16px 16px" }}
        className={`absolute z-10 overflow-visible drop-shadow-[0_4px_6px_light-dark(rgb(22_118_216/0.4),rgb(58_143_230/0.4))] transition-opacity duration-200 ${there && !speaks ? "" : "opacity-0"}`}>
        <defs>
          <linearGradient id={`${id}-body`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="light-dark(#4a9aea,#68abf0)" /><stop offset="0.5" stopColor="light-dark(#1676d8,#3a8fe6)" /><stop offset="1" stopColor="light-dark(#0f5fb3,#1676d8)" /></linearGradient>
          <linearGradient id={`${id}-shine`}><stop stopColor="#fff" stopOpacity="0" /><stop offset="0.4" stopColor="#fff" stopOpacity="0.8" /><stop offset="0.7" stopColor="#7eafff" stopOpacity="0.5" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
          <clipPath id={`${id}-shape`}><path d={WING} transform={GRID} /></clipPath>
        </defs>
        {listens && [[11, 1.6, 0.55, "0s"], [14.3, 1.2, 0.22, "-0.3s"]].map(([r, width, opacity, delay]) => <circle key={r} cx="16" cy="16" r={r} fill="none" stroke="light-dark(#1676d8,#3a8fe6)" strokeWidth={width} opacity={opacity} style={{ animationDelay: String(delay) }} className="origin-[16px_16px] animate-[wingmate-hears_0.5s_ease-in-out_infinite_alternate]" />)}
        <path d={WING} transform={GRID} fill={`url(#${id}-body)`} />
        {thinks && <g clipPath={`url(#${id}-shape)`}><rect x="7" y="-10" width="14" height="48" fill={`url(#${id}-shine)`} className="animate-[wingmate-thinks_1.1s_linear_infinite]" /></g>}
        <path d={WING} transform={GRID} fill="none" stroke="#fff" strokeOpacity="0.95" strokeWidth={1.6 / 1.13} strokeLinejoin="round" />
      </svg>
      <style>{"@keyframes wingmate-hears { from { transform: scale(1); } to { transform: scale(1.7); } } @keyframes wingmate-thinks { from { transform: rotate(25deg) translateX(-24px); } to { transform: rotate(25deg) translateX(24px); } }"}</style>
    </>
  );
}
/** WingShape: the Wing icon with its point at 3, 3 of 28. */
const GRID = "translate(3 3) scale(1.13) translate(-3.38 -3.38)";
const WING = "M3.38 3.38C3.95 2.81 4.73 2.95 5.59 3.38C9.61 5.48 14.17 6.76 19.31 7.05C21.12 7.15 21.66 9.11 20.02 9.9C17.77 10.93 15.39 11.82 13.6 13.6C11.82 15.39 10.93 17.77 9.9 20.02C9.11 21.66 7.15 21.12 7.05 19.31C6.76 14.17 5.48 9.61 3.38 5.59C2.95 4.73 2.81 3.95 3.38 3.38Z";
