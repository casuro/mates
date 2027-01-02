// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): SidebarSectionHeader and
// sidebar-section-fold, in src/renderer/src/components/sidebar.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { ChevronRight, type Icon } from "./icons";
import { cn, remember, useRemembered } from "./lib";

export const sideRing = "outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring";
/** A 24 px button of the sidebar, in a heading or on a row. */
export const sideButton = cn("flex size-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent/50 aria-expanded:bg-accent/50", sideRing);
export function SideButton({ label, icon: I, size = 14, className, onClick }: { label: string; icon: Icon; size?: number; className?: string; onClick: () => void }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className={cn(sideButton, className)}><I size={size} /></button>;
}

/**
 * One section of the sidebar: its name folds and unfolds it, which is remembered. `count` stands after the name.
 * `waiting`: something in it waits for the person, said by a dot while it is folded. `actions`: what stands at the right.
 * It is as high as its rows, and where there is no room for that, what it has scrolls on its own: the sections, which stand in one flex
 * column, all get the same height, less only where one needs less, and never under `least` px of rows. `chosen`: the one in it that is
 * open, if any, which is brought into view.
 */
export function SidebarSection({ id, title, count, waiting, actions, least, chosen, children }: { id: string; title: string; count?: number; waiting?: boolean; actions?: ReactNode; least: number; chosen?: string; children: ReactNode }) {
  const folded = useRemembered(`fold:${id}`) === "yes", body = useId(), words = `${folded ? "Show" : "Hide"} ${title}`, box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (chosen) void box.current!.querySelector("li:has([aria-current])")?.scrollIntoView({ block: "nearest" }); }, [chosen]); // it may return a promise, which an effect must not
  return (
    <section aria-label={title} style={{ minHeight: folded ? 32 : 41 + least }} className="flex max-h-max flex-[1_1_0px] flex-col transition-[min-height] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none">
      <div className="group/heading z-10 flex h-8 min-w-0 shrink-0 items-center gap-1 px-2">
        <div className="relative flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2">
          <button type="button" aria-label={words} title={words} aria-expanded={!folded} aria-controls={body} className={cn("peer absolute inset-x-0 inset-y-0.5 cursor-pointer rounded-md", sideRing)}
            onClick={() => remember.set(`fold:${id}`, folded ? "no" : "yes")} />
          <span className="pointer-events-none flex min-w-0 items-baseline gap-1.5"><h2 className="min-w-0 truncate text-xs font-semibold text-muted-foreground dark:text-muted-foreground/80">{title}</h2>
          {!!count && <span className="text-3xs text-muted-foreground tabular-nums">{count}</span>}</span>
          {folded && waiting && <span role="img" aria-label="Waiting for you" className="pointer-events-none size-1.5 shrink-0 rounded-full bg-casuro-orange" />}
          {/* An open section needs no arrow at rest. A folded one keeps it, so that what is in it can be found. */}
          <span aria-hidden className={cn("pointer-events-none flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,opacity] duration-150 peer-hover:bg-accent/50 peer-hover:text-foreground motion-reduce:transition-none", !folded && "opacity-0 group-hover/heading:opacity-100 group-has-[:focus-visible]/heading:opacity-100")}>
            <span className={cn("flex transition-transform duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", !folded && "rotate-90")}><ChevronRight size={12} /></span>
          </span>
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1 text-muted-foreground">{actions}</div>}
      </div>
      <div id={body} inert={folded} className={cn("grid min-h-0 transition-[grid-template-rows,visibility] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", folded ? "invisible grid-rows-[0fr]" : "grid-rows-[1fr]")}>
        <div ref={box} className="min-h-0 scroll-py-1 overflow-y-auto overscroll-contain [scrollbar-width:none]"><div className="px-2 pt-px pb-2">{children}</div></div>
      </div>
    </section>
  );
}
