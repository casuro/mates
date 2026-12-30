// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/status-bar, StatusBarUsageArea.tsx and usage. See THIRD_PARTY_NOTICES.md.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import dots from "./agents/dots.svg?inline";
import grokBot from "./agents/grok-bot.svg?inline";
import muse from "./agents/muse.svg?inline";
import { ArrowLeft, ArrowUpRight, ChevronRight, Loader, Refresh } from "./icons";
import { useScene } from "./first/scene";
import { iconButton, PlanMark } from "./kit";
import { ago, attempt, cn, useCover, useNow } from "./lib";
import { ServerMark } from "./Account";
import { openSettings, useAppState } from "./panes";
import type { PlanUsage, State, UsageApi, UsageWindow } from "./types";

/** Used percent at which the bar turns yellow, and red. */
const WARNING = 80, URGENT = 90;
/** Numbers read longer ago than this say so. */
const OLD = 30 * 60_000;

const clamp = (n: number) => Math.min(100, Math.max(0, n));
const whole = (n: number) => n.toLocaleString("en-US");
/** A little used is "<1", never 0. */
export const percent = (used: number) => (used > 0 && used < 1 ? "<1" : String(Math.round(clamp(used))));
/** Where Muse shows what is used: it tells no program. */
export const MUSE_USAGE = "https://muse.ai/?settings_tab=general";
const OUTSIDE = { grok: grokBot, dots, muse };
const CloudMark = ({ size }: { size: number }) => <ServerMark state={useAppState()} size={size} />;
const Mark = ({ id, size }: { id: PlanUsage["id"]; size: number }) => (id === "cloud" ? <CloudMark size={size} /> : id === "claude" || id === "codex" ? <PlanMark agent={id} size={size} /> : <img src={OUTSIDE[id]} alt="" width={size} height={size} className={cn("shrink-0", id !== "muse" && "dark:invert")} />);

/** The window that says how the plan stands: the one named, or the one closest to its limit. */
function mainOf(p: PlanUsage): UsageWindow | undefined {
  return (p.main === undefined ? undefined : p.windows[p.main]) ?? p.windows.reduce<UsageWindow | undefined>((most, w) => (most && most.used >= w.used ? most : w), undefined);
}
/** How much is used of the window that speaks for the plan. -1: not known. */
const usedOf = (p: PlanUsage) => mainOf(p)?.used ?? -1;
const hasNumbers = (p: PlanUsage) => p.windows.length > 0;
/** A cloud plan without a limit: its name is all there is to say. */
const isUncapped = (p: PlanUsage) => p.id === "cloud" && !!p.plan && !p.error && !hasNumbers(p);
/** When the plan can be used more again. With several windows used up, only once the last of them is over. */
function resetOf(p: PlanUsage) {
  const full = p.windows.flatMap((w) => (w.used >= 100 && w.resetsAt ? [w.resetsAt] : []));
  return full.length ? Math.max(...full) : mainOf(p)?.resetsAt;
}
/** "47m", "3h 54m", "6d 7h". */
export function until(at: number, now: number) {
  const m = Math.floor((at - now) / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return m < 1 ? "now" : h < 1 ? `${m}m` : d < 1 ? `${h}h${m % 60 ? ` ${m % 60}m` : ""}` : `${d}d${h % 24 ? ` ${h % 24}h` : ""}`;
}
/** A plan of this Mac whose first numbers are on their way. */
const isReading = (p: PlanUsage) => p.id !== "cloud" && p.tasks === undefined && !p.at && !p.error && !p.setup && !hasNumbers(p);
/** Said only of numbers that are truly old. */
function readAt(p: PlanUsage, now: number) {
  if (!p.at || !hasNumbers(p) || now - p.at < OLD) return null;
  const t = ago(p.at, now);
  return `Read ${t}${/^\d+[mh]$/.test(t) ? " ago" : ""}`;
}

function Bar({ used, tone, className }: { used: number; /** Green while all is well, instead of grey. */ tone?: boolean; className: string }) {
  return (
    <span aria-hidden className={cn("block overflow-hidden rounded-full bg-tint/18", className)}>
      <span className={cn("block h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none", used >= URGENT ? "bg-destructive" : used >= WARNING ? "bg-casuro-yellow" : tone ? "bg-(--going)" : "bg-muted-foreground/50")} style={{ width: `${clamp(used)}%` }} />
    </span>
  );
}

/** A plan in the bottom bar. A number that is not known is never a 0. */
function Chip({ p, now }: { p: PlanUsage; now: number }) {
  const main = mainOf(p);
  return (
    <span className="flex items-center gap-[5px]" title={[p.name, hasNumbers(p) ? readAt(p, now) : isUncapped(p) ? null : isReading(p) ? "Loading" : p.error ?? "No reading yet"].filter(Boolean).join("\n")}>
      <span className={cn("flex", p.id === "grok" && "opacity-65")}><Mark id={p.id} size={12} /></span><span className="sr-only">{p.name}</span>
      {main ? <span className="text-foreground tabular-nums">{percent(main.used)}<span className="text-[0.82em] opacity-70">%</span></span>
        : isReading(p) ? <Loader size={11} className="animate-spin" /> : <span>{isUncapped(p) ? p.plan : "-"}</span>}
    </span>
  );
}

function RefreshButton({ busy, onRefresh, size, className }: { busy: boolean; onRefresh: () => void; size: number; className: string }) {
  // Not `disabled`: the keyboard would lose its place.
  return <button type="button" aria-label="Refresh usage" title="Refresh usage" aria-disabled={busy} onClick={onRefresh} className={className}><Refresh size={size} className={cn(busy && "motion-safe:animate-spin")} /></button>;
}

const line = "flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] leading-5 text-foreground plain-focus transition-colors hover:bg-tint/10 focus-visible:bg-tint/14 disabled:pointer-events-none";
const Name = ({ p }: { p: PlanUsage }) => <span className="min-w-0 truncate font-medium">{p.name}{p.plan && <span className="font-normal text-muted-foreground"> · {p.plan}</span>}</span>;
const Tile = ({ p }: { p: PlanUsage }) => <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary"><Mark id={p.id} size={13} /></span>;

function PlanLine({ p, now, onOpen }: { p: PlanUsage; now: number; onOpen: () => void }) {
  const used = usedOf(p), reset = resetOf(p), old = readAt(p, now), more = hasNumbers(p) || !!p.error;
  if (p.tasks !== undefined) return (
    <button type="button" data-plan={p.id} disabled={p.id !== "muse"} onClick={() => void attempt(window.api.openLink(MUSE_USAGE))} className={line}>
      <Tile p={p} /><Name p={p} />
      <span className="ml-auto shrink-0 text-xs font-medium tabular-nums">{p.tasks} {p.tasks === 1 ? "task" : "tasks"} <span className="font-normal text-muted-foreground">this week</span></span>
      {p.id === "muse" ? <ArrowUpRight size={14} className="shrink-0 text-muted-foreground" /> : <span className="w-3.5 shrink-0" />}
    </button>
  );
  return (
    <button type="button" data-plan={p.id} disabled={!more} onClick={onOpen} className={line}>
      <Tile p={p} /><Name p={p} />
      {hasNumbers(p) ? (
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {old ? <span className="text-2xs text-muted-foreground">{old}</span> : reset && <span className="text-2xs text-muted-foreground" title="Until it resets">{until(reset, now)}</span>}
          <Bar used={used} className="h-[5px] w-[30px]" />
          <span className="min-w-9 text-right text-xs font-medium tabular-nums">{percent(used)}%</span>
        </span>
      ) : isReading(p) ? <Loader size={13} className="ml-auto animate-spin text-muted-foreground" /> : !isUncapped(p) && <span className="ml-auto min-w-0 flex-1 truncate text-right text-2xs text-muted-foreground" title={p.error}>{p.error ?? "No reading yet"}</span>}
      {more && <ChevronRight size={14} className="shrink-0 text-muted-foreground" />}
    </button>
  );
}

function Window({ label, used, value, resetsAt, now }: { label: string; used: number; value: string; resetsAt?: number; now: number }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate"><span className="font-semibold text-foreground">{label}</span>{resetsAt && <span className="text-muted-foreground"> · resets {resetsAt - now < 60_000 ? "now" : `in ${until(resetsAt, now)}`}</span>}</span>
        <span className="shrink-0 font-semibold text-foreground tabular-nums">{value}</span>
      </div>
      <Bar used={used} tone className="h-[6px] w-full" />
    </div>
  );
}

/** All of one plan's windows. */
function PlanDetails({ p, now }: { p: PlanUsage; now: number }) {
  const old = readAt(p, now);
  return (
    <div className="space-y-3 px-3.5 pt-3 pb-3.5">
      {p.windows.map((w) => <Window key={w.label} label={w.label} used={w.used} value={`${percent(w.used)}%`} resetsAt={w.resetsAt} now={now} />)}
      {p.credits && <p data-selectable className="text-muted-foreground tabular-nums"><span className="font-semibold text-foreground">{whole(p.credits.left)}</span>{p.credits.of ? ` of ${whole(p.credits.of)}` : ""} credits left</p>}
      {p.error && <p data-selectable className="whitespace-normal text-muted-foreground">{p.error}</p>}
      {old && <p className="text-muted-foreground">{old}</p>}
    </div>
  );
}

const ORDER: PlanUsage["id"][] = ["claude", "codex", "grok", "dots", "muse", "cloud"];
/** Every plan the person has, as last read, and kept up to date. Always in the same order. */
const NONE: PlanUsage[] = [];
export function useUsage(state: State) {
  const api: UsageApi = window.api.usage, scene = useScene(), still = !!scene, [heard, setPlans] = useState<PlanUsage[]>([]), plans = scene ? scene.usage ?? NONE : heard;
  // A plan signed in to since is one more to read.
  const ready = JSON.stringify([state.agents && [state.agents.claude.ok, state.agents.codex.ok], state.cloud.account?.workspaceId]);
  useEffect(() => {
    if (still) return;
    let on = true, heard = false;
    const off = api.onUsage((u) => { heard = true; setPlans(u); });
    api.get().then((u) => { if (on && !heard) setPlans(u); }, () => {});
    return () => { on = false; off(); };
  }, [api, ready, still]);
  return { plans: useMemo(() => [...plans].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)), [plans]), refresh: useCallback(() => attempt(api.refresh().then(setPlans)), [api]) };
}

/** Grok's own plan, for Settings: `setup` is what is left to do before there is a number. null: not looked up yet. */
export function useGrokUsage(state: State): { setup?: PlanUsage["setup"]; used?: number; resetsAt?: number; error?: string; /** The first number is on its way. */ reading?: boolean } | null {
  const p = useUsage(state).plans.find((u) => u.id === "grok" && (u.setup || u.tasks === undefined)), main = p && mainOf(p);
  return p ? { setup: p.setup, used: main?.used, resetsAt: main?.resetsAt, error: p.error, reading: isReading(p) } : null;
}

/** What is used of each plan, at the start of the bottom bar, whichever mate is open. */
export function Usage({ state }: { state: State }) {
  const { plans: all, refresh: read } = useUsage(state), [busy, setBusy] = useState(false), [open, setOpen] = useState(false), [of, setOf] = useState<PlanUsage["id"] | null>(null);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), now = useNow(60_000);
  useCover(open);

  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    await read();
    setBusy(false);
  };
  const shut = (back = true) => { setOpen(false); setOf(null); if (back) button.current?.focus(); };
  const go = (then: () => void) => { shut(false); then(); };
  const items = () => [...(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];

  useEffect(() => {
    if (!open) return;
    const lost = () => { setOpen(false); setOf(null); }; // a press elsewhere, on a native view, or another app
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) lost(); };
    document.addEventListener("pointerdown", away, true); window.addEventListener("blur", lost);
    return () => { document.removeEventListener("pointerdown", away, true); window.removeEventListener("blur", lost); };
  }, [open]);
  // Into the first plan, into the way back, and out again to the plan that was looked at.
  const was = useRef<PlanUsage["id"] | null>(null);
  useEffect(() => {
    if (!open) { was.current = null; return; }
    (of ? items()[0] : panel.current?.querySelector<HTMLElement>(was.current ? `[data-plan=${was.current}]` : "[data-plan]:not(:disabled)") ?? items()[0])?.focus();
    was.current = of;
  }, [open, of]);

  // Setting Grok up belongs to Settings: here it has a number, or it is not there.
  const plans = all.filter((p) => !p.setup || p.tasks !== undefined), shares = plans.filter((p) => p.tasks === undefined);
  if (!plans.length) return null;
  const one = plans.find((p) => p.id === of), cloud = plans.some((p) => p.id === "cloud");
  const keys = (e: KeyboardEvent) => {
    if (!open) { if (e.key === "ArrowUp" && e.target === button.current) { e.preventDefault(); setOpen(true); } return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); return; }
    const on = document.activeElement as HTMLElement, rows = items(), at = rows.indexOf(on);
    if (e.key === "ArrowLeft" && one) { e.preventDefault(); setOf(null); return; }
    if (e.key === "ArrowRight" && on.dataset.plan) { e.preventDefault(); on.click(); return; }
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? Math.max(at, 0) - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
    if (to !== null) { e.preventDefault(); rows[(to + rows.length) % rows.length]?.focus(); }
  };
  const head = (start: ReactNode) => (
    <div className="flex items-center gap-2 border-b border-border px-3.5 pt-3 pb-2">
      {start}
      <RefreshButton busy={busy} onRefresh={() => void refresh()} size={14} className={cn(iconButton, "-mr-1 ml-auto")} />
    </div>
  );

  return (
    <div ref={box} onKeyDown={keys} onBlur={(e) => { if (open && e.relatedTarget && !box.current?.contains(e.relatedTarget)) shut(false); }} className="-ml-1 flex shrink-0 items-center gap-2">
      <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? shut() : setOpen(true))}
        className="flex h-5 items-center gap-3.5 rounded px-1 outline-none hover:bg-tint/8 focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-tint/8">
        {shares.every(isUncapped) ? <span className="sr-only">Usage</span> : <span>Used</span>}
        {shares.map((p) => <Chip key={p.id} p={p} now={now} />)}
      </button>
      <RefreshButton busy={busy} onRefresh={() => void refresh()} size={11} className="flex size-5 items-center justify-center rounded outline-none hover:bg-tint/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" />
      {open && (
        <div ref={panel} role="dialog" aria-label="Usage" className="appear fixed bottom-8 left-2 z-30 max-h-[calc(100vh-48px)] w-[440px] max-w-[calc(100vw-16px)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-[12px] border border-menu-border bg-popover text-xs text-popover-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.08)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          {one ? <>
            {head(<><button type="button" aria-label="Back" title="Back" onClick={() => setOf(null)} className={cn(iconButton, "-mx-1")}><ArrowLeft size={14} /></button><Tile p={one} /><span className="flex min-w-0 text-[13px] leading-5"><Name p={one} /></span></>)}
            <PlanDetails p={one} now={now} />
          </> : <>
            {head(<h2 className="text-[13px] leading-6 font-semibold">Usage</h2>)}
            {plans.map((p) => <PlanLine key={p.id} p={p} now={now} onOpen={() => setOf(p.id)} />)}
            <div className="border-t border-border">
              {cloud && <button type="button" onClick={() => go(() => openSettings("usage"))} className={cn(line, "justify-between")}>Usage details<ChevronRight size={14} className="text-muted-foreground" /></button>}
              <button type="button" onClick={() => go(() => openSettings("plans"))} className={cn(line, "justify-between")}>Manage accounts<ChevronRight size={14} className="text-muted-foreground" /></button>
            </div>
          </>}
        </div>
      )}
    </div>
  );
}
