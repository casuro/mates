import { useState } from "react";
import { AppPanel } from "./apps";
import { isBare } from "./cloud";
import { useScene } from "./first/scene";
import { Home } from "./Home";
import { cn, dragEdge, edgeClass, useCover } from "./lib";
import { PaneArea } from "./PaneArea";
import { PANEL, SIDEBAR, usePanel, usePanes, useSidebar } from "./panes";
import { RightPanel } from "./RightPanel";
import { Settings } from "./settings/Settings";
import { BottomBar, Corner } from "./Shell";
import { Sidebar } from "./Sidebar";
import type { State } from "./types";

/** Everything in the window: the sidebar, what is open, the panel at the right and the bottom bar. */
export function Desk({ state, settings }: { state: State; /** Its pages are over what is open. */ settings: boolean }) {
  const { mateId, appId } = usePanes(), sidebar = useSidebar(), panel = usePanel(), bare = isBare(state), scene = useScene();
  const app = appId && state.apps?.some((a) => a.id === appId) ? appId : undefined, mate = state.mates.find((m) => m.id === mateId);
  const side = !bare && panel.shown && (!!mate || !!app);
  return (
    <>
      <div className="flex min-h-0 flex-1">
        {settings ? <Settings state={state} /> : sidebar.shown && (
          <div className="relative flex shrink-0 flex-col text-worktree-sidebar-foreground [--surface:var(--shell-frame)]" style={{ width: sidebar.width }}>
            <Corner over /><Sidebar state={state} />
            <SideEdge label="Sidebar width" {...SIDEBAR} width={sidebar.width} onWidth={sidebar.setWidth} side="right" />
          </div>
        )}
        <main className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden border-b border-sidebar-border bg-chat-pane", settings && "hidden!", sidebar.shown ? "rounded-bl-lg border-l" : "", !side && "mr-1.5 rounded-br-lg border-r")}>
          {bare ? <div className="flex min-w-0 flex-1 flex-col">{sidebar.shown ? <div className="drag h-9 shrink-0" /> : <Corner over={false} />}<Home active /></div> : <PaneArea />}
        </main>
        {side && !settings && (
          <div className="relative flex shrink-0 flex-col border-l border-worktree-sidebar-section-divider [--surface:var(--sidebar)]" style={{ width: panel.width }}>
            {app ? scene?.panelBody ?? <AppPanel key={app} appId={app} /> : <RightPanel mateId={mateId!} />}
            <SideEdge label="Side panel width" {...PANEL} width={panel.width} onWidth={panel.setWidth} side="left" />
          </div>
        )}
      </div>
      <BottomBar state={state} />
    </>
  );
}

function SideEdge({ label, least, usual, most, width, onWidth, side }: { label: string; least: number; usual: number; most: number; width: number; onWidth: (px: number) => void; side: "left" | "right" }) {
  const [dragging, setDragging] = useState(false), way = side === "right" ? 1 : -1;
  useCover(dragging); // the live page would take the pointer from the edge
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={width} aria-valuemin={least} aria-valuemax={most} tabIndex={0} onDoubleClick={() => onWidth(usual)}
      onKeyDown={(e) => { const by = e.key === "ArrowLeft" ? -12 : e.key === "ArrowRight" ? 12 : 0; if (by) { e.preventDefault(); onWidth(width + by * way); } }}
      onPointerDown={(e) => { const from = e.clientX; dragEdge(e, (x) => onWidth(width + (x - from) * way), setDragging); }} className={cn(edgeClass(dragging), side === "right" ? "-right-[5px]" : "-left-[5px]")} />
  );
}
