// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/app-shell/chrome/TitlebarLeftControls.tsx, components/status-bar/StatusBarSurface.tsx. See THIRD_PARTY_NOTICES.md.
import { LinkStatus } from "./Account";
import { PanelLeft } from "./icons";
import { attempt, cn } from "./lib";
import { toggleSidebar } from "./panes";
import type { State } from "./types";
import { Usage } from "./Usage";

export const frameButton = "flex h-6 shrink-0 items-center justify-center rounded-sm px-2 text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground";
/** The room the window's own buttons take. main.cjs marks <html data-full> in full screen, where they are hidden. */
export const lights = "w-[72px] shrink-0 in-data-full:w-2";

/** The start of the top row, the same over the sidebar as before the first tab when that is hidden: nothing in it moves. */
export function Corner({ over }: { over: boolean }) {
  return (
    <header className="drag flex h-9 shrink-0 items-center">
      <span className={lights} />
      <span className="mr-1 ml-0.5 px-1.5 text-xs font-semibold text-worktree-sidebar-foreground">Mates</span>
      <button type="button" aria-label={over ? "Hide the sidebar" : "Show the sidebar"} title={over ? "Hide the sidebar" : "Show the sidebar"} onClick={toggleSidebar} className={frameButton}><PanelLeft size={16} /></button>
    </header>
  );
}

export function BottomBar({ state }: { state: State }) {
  const working = state.mates.filter((m) => m.status === "working").length + (state.apps ?? []).filter((a) => a.status === "building").length;
  return (
    <footer className={cn("relative flex h-6 shrink-0 items-center gap-4 overflow-clip px-3.5 text-xs whitespace-nowrap text-muted-foreground")}>
      <Usage state={state} />
      <span className="flex-1" />
      {working > 0 && <span className="tabular-nums">{working} working</span>}
      <LinkStatus state={state} />
    </footer>
  );
}
