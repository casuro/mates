// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/settings, its sidebar and the page around it. See THIRD_PARTY_NOTICES.md.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccountButton, SignInRow } from "../Account";
import { cloudName, isEnded } from "../cloud";
import { ArrowLeft, ChevronRight, X } from "../icons";
import { IconButton } from "../kit";
import { cn, useCover } from "../lib";
import { closeSettings, openSettings, useSettings } from "../panes";
import type { State } from "../types";
import { BODIES } from "./bodies";
import { pagesFor, type PageDef } from "./pages";

const ring = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
const row = cn("flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-0.5 text-left text-[13px] leading-5 transition-colors", ring);
const quiet = "text-worktree-sidebar-foreground/80 hover:bg-worktree-sidebar-accent/70 hover:text-worktree-sidebar-foreground";

/** The whole window but the bottom bar, over what was open, which comes back as it was. */
export function Settings({ state }: { state: State }) {
  const { page: wanted } = useSettings(), box = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), [scrolled, setScrolled] = useState(false);
  const cloud = !!state.cloud.account && !!window.api.settings, admin = !!state.cloud.account?.admin, agents = !!state.outside, wingmate = !!state.wingmate, own = !!state.cloud.server?.own;
  const pages = useMemo(() => pagesFor({ cloud, admin, agents, wingmate, own }).filter((p) => BODIES[p.id]), [cloud, admin, agents, wingmate, own]);
  const page = pages.find((p) => p.id === wanted) ?? pages[0], Body = BODIES[page.id]!;
  useCover();

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, []);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) { e.preventDefault(); closeSettings(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useLayoutEffect(() => { scroller.current!.scrollTop = 0; }, [page.id]);

  return (
    <div ref={box} tabIndex={-1} className="plain-focus flex min-h-0 min-w-0 flex-1">
      <Side state={state} pages={pages} page={page} />
      <main className="mr-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-b-lg border-x border-b border-sidebar-border bg-chat-pane [--surface:var(--chat-canvas)]">
        <header className={cn("drag flex h-9 shrink-0 items-center gap-1.5 border-b pr-1.5 pl-4", scrolled ? "border-border" : "border-transparent")}>
          <span className="text-muted-foreground">Settings</span><ChevronRight size={13} className="text-muted-foreground" /><span className="truncate font-medium">{page.title}</span>
          <IconButton label="Close settings" onClick={closeSettings} className="ml-auto"><X size={15} /></IconButton>
        </header>
        <div ref={scroller} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 4)} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
          <div className="mx-auto w-full max-w-[784px] px-6 pt-4 pb-14"><Body key={`${state.cloud.account?.workspaceId}/${page.id}`} /></div>
        </div>
      </main>
    </div>
  );
}

function Side({ state, pages, page }: { state: State; pages: PageDef[]; page: PageDef }) {
  const group = (title: string, of: PageDef["group"]) => {
    const some = pages.filter((p) => p.group === of);
    return some.length > 0 && <Group title={title}>{some.map(({ id: one, title: name, icon: I }) => (
      <button key={one} type="button" aria-current={one === page.id ? "page" : undefined} onClick={() => openSettings(one)}
        className={cn(row, one === page.id ? "bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground" : quiet)}>
        <I size={15} className={one === page.id ? undefined : "opacity-65"} /><span className="truncate">{name}</span>
      </button>
    ))}</Group>;
  };
  return (
    <nav aria-label="Settings" className="flex w-[232px] shrink-0 flex-col text-worktree-sidebar-foreground [--surface:var(--shell-frame)]">
      <div className="drag h-9 shrink-0" />
      <button type="button" onClick={closeSettings} className={cn(row, quiet, "mx-2 mt-1 mb-3 h-8 w-auto!")}><ArrowLeft size={15} className="opacity-65" />Back</button>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-3">
        {group("App", "app")}
        {group(state.cloud.account?.workspace ?? cloudName(state), "workspace")}
        {group("Admin", "admin")}
        {!state.cloud.account && <Group title={cloudName(state)}><SignInRow state={state} className={cn(row, quiet)} /></Group>}
      </div>
      {state.cloud.account && <div className="flex shrink-0 items-center border-t border-worktree-sidebar-border px-2 py-1.5">{isEnded(state) ? <SignInRow state={state} className="h-6 px-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground" /> : <AccountButton account={state.cloud.account} />}</div>}
    </nav>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-0.5"><h2 className="mb-0.5 truncate px-2 text-xs leading-5 font-medium text-worktree-sidebar-foreground/65">{title}</h2>{children}</section>
);
