// The row is Sidebar.tsx's MateRow, ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md).
import { signInNow } from "../Account";
import { ArrowUpRight, CircleAlert, Columns, Ellipsis, Plus } from "../icons";
import { isEnded, waitingApps } from "../cloud";
import { Menu } from "../kit";
import { ago, attempt, cn, useNow } from "../lib";
import { open, useAppState, usePanes, type Where } from "../panes";
import { SideButton, SidebarSection, sideButton, sideRing } from "../SidebarSection";
import type { AppRow } from "../types";
import { AppCover } from "./AppCover";
import { askApp } from "./ask";
import { appMenu } from "./menu";

export const APP_STATUS: Record<AppRow["status"], string> = { building: "Building", waiting: "Waiting for you", ready: "Not published", live: "Live", paused: "Paused", failed: "Failed" };

/** The apps in the sidebar. Not there at all when the organization has none of it; signed out, only its heading, whose + signs in. */
export function AppsSection() {
  const state = useAppState(), { apps, cloud } = state, ended = isEnded(state), { appId } = usePanes(), now = useNow(30_000);
  const out = !cloud.account;
  if (!apps && !out) return null;
  return (
    <SidebarSection id="apps" title="Apps" count={apps?.length} least={Math.min(apps?.length ?? 0, 2) * 48} chosen={apps?.find((a) => a.id === appId)?.id} waiting={waitingApps(state).length > 0}
      actions={<SideButton label="New app" icon={Plus} onClick={() => { if (apps) askApp({ what: "new" }); else signInNow(state); }} />}>
      {!!apps?.length && <ul>{apps.map((a) => <Row key={a.id} app={a} ended={ended && a.where === "cloud"} on={a.id === appId} time={ago(a.since ?? a.updatedAt, now)} />)}</ul>}
    </SidebarSection>
  );
}

/** Someone else's is only used: it opens where it lives. */
export function openApp({ id, mine, url }: AppRow, where?: Where) { if (mine) open({ appId: id }, where); else if (url) void attempt(window.api.openLink(url)); }

/** The picture, with its mark in a gap cut from it, so whatever is behind the row shows through. */
export function Face({ app, ended }: { app: AppRow; ended: boolean }) {
  const working = app.status === "building", marked = app.mine && !(ended && app.status !== "failed") && (working || app.status === "waiting" || app.status === "failed"), gap = app.status === "waiting" ? 6 : 8;
  return (
    <span className="relative mr-2 shrink-0">
      <span className="flex" style={marked ? { maskImage: `radial-gradient(circle at calc(100% - 1px) calc(100% - 1px), transparent ${gap}px, #000 ${gap + 0.5}px)` } : undefined}><AppCover app={app} size={32} /></span>
      {marked && (
        <span aria-hidden className="absolute right-px bottom-px flex size-0 items-center justify-center">
          {app.status === "failed" ? <CircleAlert size={12} className="shrink-0 text-destructive" />
            : <span className={cn("shrink-0 rounded-full", working ? "size-3 animate-spin border-2 border-(--going)/25 dark:border-(--going)/30 border-t-(--going)! motion-reduce:border-(--going)" : "size-2 bg-casuro-orange")} />}
        </span>
      )}
    </span>
  );
}

const active = "group-hover/row:opacity-100 group-hover/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[[aria-expanded=true]]/row:opacity-100 group-has-[[aria-expanded=true]]/row:pointer-events-auto";

function Row({ app, ended, on, time }: { app: AppRow; ended: boolean; on: boolean; time: string }) {
  const { mine, url } = app, fresh = app.unread && !on, words = ended && (app.status === "building" || app.status === "waiting") ? "" : app.doing || APP_STATUS[app.status], items = appMenu(app, undefined, ended);
  const go = () => openApp(app);
  return (
    <li className={cn("group/row relative rounded-lg border border-transparent", on ? "bg-tint/7.5 dark:bg-tint/9" : "hover:bg-tint/4.5 dark:hover:bg-tint/5.5")}>
      <button type="button" title={app.name} aria-current={on || undefined} disabled={!mine && !url} onClick={go} className={cn("flex min-h-[46px] w-full items-center rounded-lg py-1.25 pr-2.5 pl-1.25 text-left", sideRing)}>
        <Face app={app} ended={ended} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-5", fresh ? "font-medium text-foreground" : on ? "text-foreground" : "text-foreground/80")}>{app.name}</span>
            <span className="inline-flex min-w-[2.5em] shrink-0 group-hover/row:min-w-11 group-has-[:focus-visible]/row:min-w-11 group-has-[[aria-expanded=true]]/row:min-w-11 items-center justify-end text-3xs leading-none whitespace-nowrap text-muted-foreground tabular-nums group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0 group-has-[[aria-expanded=true]]/row:opacity-0">{time}</span>
          </span>
          <span className={cn("truncate text-xs leading-4", fresh ? "text-foreground" : "text-muted-foreground")}>{words}</span>
        </span>
        {fresh && <span className="sr-only">New message</span>}
      </button>
      <div className={cn("pointer-events-none absolute top-0.5 right-1 flex text-muted-foreground opacity-0", active)}>
        {mine ? <>
          <SideButton label={`Open ${app.name} beside`} icon={Columns} onClick={() => open({ appId: app.id }, "beside")} className="hover:text-foreground" />
          {items.length > 0 && <Menu label={`More for ${app.name}`} align="right" className={cn(sideButton, "hover:text-foreground")} trigger={<Ellipsis size={16} />} items={items} />}
        </> : url && <SideButton label={`Open ${app.name}`} icon={ArrowUpRight} onClick={go} className="hover:text-foreground" />}
      </div>
    </li>
  );
}
