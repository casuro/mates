// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): SidebarNav,
// SidebarToolbar and BotSidebarRow, in src/renderer/src/components/sidebar and bots.
import { useEffect, useState, type ReactNode } from "react";
import { Bell, Columns, Ellipsis, Pencil, Plus, Search, Settings, Share, Stop, Trash, Wing, type Icon } from "./icons";
import { MarkedFace } from "./Avatar";
import { useScene } from "./first/scene";
import { Menu } from "./kit";
import { AccountButton, CloudNote, SignInRow } from "./Account";
import { isBare, isEnded, isOffline, waitingApps } from "./cloud";
import { ago, attempt, cn, firstLine, useLastWords, useNow } from "./lib";
import { ask, open, openSettings, useAsked, usePanes, type PageName } from "./panes";
import { connecting } from "./outside";
import { LibrarySection } from "./library/LibrarySection";
import { ProjectsButton } from "./projects/ProjectsButton";
import { RunsMark, runsName, runsOf } from "./RunsOn";
import { SideButton, sideButton, SidebarSection, sideRing as ring } from "./SidebarSection";
import { shareMate } from "./ShareMate";
import type { Mate, State, Wingmate } from "./types";
import { UpdateCard } from "./UpdateCard";
import { UpdateRow } from "./UpdateRow";

const nav = cn("group flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] leading-5 font-medium tracking-tight transition-colors", ring);
const resting = "text-worktree-sidebar-foreground/65 dark:text-worktree-sidebar-foreground/60 hover:bg-tint/8";
function PageRow({ page, icon: I, label, on, children }: { page: PageName; icon: Icon; label: string; on: boolean; children?: ReactNode }) {
  return (
    <button type="button" aria-current={on ? "page" : undefined} onClick={() => open({ page })} className={cn(nav, on ? "bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground" : resting)}>
      <I size={16} strokeWidth={on ? 2.25 : 1.75} className={cn("shrink-0 text-worktree-sidebar-foreground", !on && "opacity-40")} /><span className="min-w-0 flex-1 truncate">{label}</span>{children}
    </button>
  );
}

/** Opens the bar at the top of the screen. While it is live the row says so, and its own button ends it. There only where Wingmate is. */
function WingmateRow() {
  const scene = useScene(), still = !!scene, [heard, setNow] = useState<Wingmate | null>(null), now = scene ? scene.wingmate ?? null : heard;
  useEffect(() => {
    const { mac } = window.api;
    if (!mac || still) return;
    let heard = false;
    const off = mac.onState((s) => { heard = true; setNow(s); });
    void mac.state().then((s) => { if (!heard) setNow(s); });
    return off;
  }, [still]);
  if (!now) return null;
  const live = !!now.live;
  return (
    <div className="relative">
      <button type="button" aria-pressed={live} aria-disabled={live || undefined} onClick={() => { if (!live) void attempt(window.api.mac!.toggle()); }} className={cn(nav, live ? "cursor-default! bg-worktree-sidebar-accent pr-8 text-worktree-sidebar-accent-foreground" : resting)}>
        <Wing size={16} strokeWidth={live ? 2.25 : 1.75} className={cn("shrink-0 text-worktree-sidebar-foreground", !live && "opacity-40")} /><span className="min-w-0 truncate">Wingmate</span>
        {live ? <span className="h-4 shrink-0 rounded-full bg-(--going)/14 px-1.5 text-[10.5px] leading-4 text-[color-mix(in_srgb,var(--going)_80%,var(--ink))]">Live</span>
          : now.shortcut && <kbd className="ml-auto hidden shrink-0 font-sans text-3xs text-worktree-sidebar-foreground/65 dark:text-worktree-sidebar-foreground/55 group-hover:block group-focus-visible:block">⌃⌥Space</kbd>}
      </button>
      {live && <SideButton label="Stop Wingmate" icon={Stop} onClick={() => void attempt(window.api.mac!.stop())} className="absolute inset-y-0 right-1 my-auto text-muted-foreground hover:bg-tint/10 hover:text-foreground" />}
    </div>
  );
}

const active = "group-hover/row:opacity-100 group-hover/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[[aria-expanded=true]]/row:opacity-100 group-has-[[aria-expanded=true]]/row:pointer-events-auto";

function MateRow({ mate, state, on, line, time }: { mate: Mate; state: State; on: boolean; line: string; time: string }) {
  const fresh = mate.unread && !on, runs = runsOf(mate), offline = isOffline(mate, state);
  const mark = runs && <span role="img" aria-label={`Runs on ${runsName(runs, state)}`} title={runsName(runs, state)} className="flex shrink-0 opacity-70 dark:brightness-150"><RunsMark runs={runs} state={state} size={11} /></span>;
  return (
    <li className={cn("group/row relative rounded-lg border border-transparent", on ? "bg-tint/7.5 dark:bg-tint/9" : "hover:bg-tint/4.5 dark:hover:bg-tint/5.5")}>
      <button type="button" aria-current={on || undefined} onClick={() => open({ mateId: mate.id })} className={cn("flex min-h-[46px] w-full items-center rounded-lg py-1.25 pr-2.5 pl-1.25 text-left", ring)}>
        <MarkedFace mate={mate} size={32} offline={offline} quiet className="mr-2" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-5", fresh ? "font-medium text-foreground" : on ? "text-foreground" : "text-foreground/80")}>{mate.name}</span>
            <span className="inline-flex min-w-[2.5em] shrink-0 items-center justify-end text-3xs leading-none whitespace-nowrap text-muted-foreground tabular-nums group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0 group-has-[[aria-expanded=true]]/row:opacity-0">{line ? time : mark}</span>
          </span>
          {line && <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <span className={cn("min-w-0 flex-1 truncate", fresh && !offline && "text-foreground")}>{line}</span>
            {mark}
          </span>}
        </span>
        {(fresh || (!offline && mate.status !== "idle")) && <span className="sr-only">{fresh ? "New message" : mate.status === "working" ? "Working" : "Needs you"}</span>}
      </button>
      <div className={cn("pointer-events-none absolute right-1 flex text-muted-foreground opacity-0", line ? "top-0.5" : "inset-y-0 my-auto h-6", active)}>
        <SideButton label={`Open ${mate.name} beside`} icon={Columns} onClick={() => open({ mateId: mate.id }, "beside")} className="hover:text-foreground" />
        {(!offline || mate.home === "mac") && <Menu label={`More for ${mate.name}`} align="right" className={cn(sideButton, "hover:text-foreground")} trigger={<Ellipsis size={16} />} items={[
          ...(mate.problem ? [] : [{ label: "Edit", icon: <Pencil size={15} />, onPick: () => ask({ what: "edit" as const, mateId: mate.id }) }, { label: "Share", icon: <Share size={15} />, onPick: () => void shareMate(mate.id) }]),
          { label: "Remove", icon: <Trash size={15} />, danger: true, onPick: () => ask({ what: "remove", mateId: mate.id }) },
        ]} />}
      </div>
    </li>
  );
}

/** Everything under the window's top row, filling the width App.tsx gives it. */
export function Sidebar({ state }: { state: State }) {
  const { mates, cloud } = state, waits = state.needs.length + waitingApps(state).length, { mateId, tab } = usePanes(), none = isBare(state), page = tab && "page" in tab ? tab.page : undefined;
  const searching = useAsked()?.what === "switch", agents = connecting(state, 16), last = useLastWords(mates.map((m) => m.id)), now = useNow(30_000);
  const rows = mates.map((m) => {
    const words = last[m.id], offline = isOffline(m, state), busy = m.status !== "idle" && !offline, at = offline ? null : busy ? m.since : words?.at;
    return { mate: m, line: offline ? "Offline" : busy ? m.doing || "Working" : words ? firstLine(words.routine ?? words.text) : "", time: at ? ago(at, now) : "" };
  });
  return (
    <nav aria-label="Mates" className="flex min-h-0 flex-1 flex-col">
      {/* With nothing a mate could run on, there is nothing yet to search, see or make. */}
      {!none && <>
        <div className="flex shrink-0 flex-col gap-0.5 px-2 py-2">
          <button type="button" onClick={() => ask({ what: "switch" })} className={cn(nav, searching ? "bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground" : resting)}>
            <Search size={16} strokeWidth={1.75} className="shrink-0 text-worktree-sidebar-foreground opacity-40" /><span className="min-w-0 flex-1 truncate">Search</span>
            <kbd className="hidden font-sans text-3xs text-worktree-sidebar-foreground/65 dark:text-worktree-sidebar-foreground/55 group-hover:block group-focus-visible:block">⌘K</kbd>
          </button>
          <PageRow page="activity" icon={Bell} label="Activity" on={page === "activity"}>
            {waits > 0 && <span className="shrink-0 rounded-full bg-primary px-1.5 py-px text-[10px] leading-[15px] font-medium text-primary-foreground tabular-nums">{waits}<span className="sr-only"> waiting for you</span></span>}
          </PageRow>
          <WingmateRow />
        </div>
        {/* Each section scrolls on its own. This does only in a window too low for the least of them all. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:none]">
          <SidebarSection id="mates" title="Mates" count={mates.length} least={Math.min(mates.length, 2) * 48} chosen={mates.find((m) => m.id === mateId)?.id} waiting={mates.some((m) => m.status === "waiting" && !isOffline(m, state))} actions={!agents.length ? <SideButton label="New mate" icon={Plus} onClick={() => ask({ what: "new" })} />
            : <Menu label="Add" align="right" className={sideButton} trigger={<Plus size={14} />} items={[{ label: "New mate", icon: <Plus size={15} />, onPick: () => ask({ what: "new" }) }, "line", ...agents.map(({ label, icon, go }) => ({ label, icon, onPick: go }))]} />}>
            <ul>{rows.map((r) => <MateRow key={r.mate.id} {...r} state={state} on={mateId === r.mate.id} />)}</ul>
          </SidebarSection>
          <LibrarySection />
        </div>
      </>}
      <UpdateCard update={state.update} fresh={!mates.length && !cloud.account}><UpdateRow update={state.update} /></UpdateCard>
      <div className="mt-auto flex shrink-0 items-center gap-1 border-t border-worktree-sidebar-border px-2 py-1.5">
        <SideButton label="Settings" icon={Settings} size={16} onClick={() => openSettings()} className="text-muted-foreground hover:text-foreground" />
        {cloud.account && !isEnded(state) ? <div className="flex min-w-0 flex-1 items-center gap-1"><AccountButton account={cloud.account} /><CloudNote state={state} /></div> : !none && <SignInRow state={state} className="h-6 px-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground" />}
        <ProjectsButton />
      </div>
    </nav>
  );
}
