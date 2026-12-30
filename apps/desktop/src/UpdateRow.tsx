// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): SidebarUpdatePill, in
// src/renderer/src/components/sidebar/updates, and the outline button in components/ui/button.tsx.
import { CircleAlert, CircleCheck, type Icon } from "./icons";
import { cn, complain } from "./lib";
import { sideRing } from "./SidebarSection";
import type { Update } from "./types";

/** What is told here. Looking and downloading go on quietly. */
const STAGES: Partial<Record<Update["state"], { icon: Icon; tone: string; words: string; press: string }>> = {
  ready: { icon: CircleCheck, tone: "text-(--going)", words: "Update ready", press: "Restart" },
  failed: { icon: CircleAlert, tone: "", words: "Update failed", press: "Try again" },
};

/** A newer version of the app, just above the sidebar's bottom bar, which it stands on also when nothing else is above. */
export function UpdateRow({ update }: { update?: Update }) {
  const stage = update && STAGES[update.state];
  if (!stage) return null;
  const { icon: I, tone } = stage, failed = update.state === "failed", words = update.waiting ? "Waiting for mates" : stage.words, press = update.waiting ? "Now" : stage.press;
  return (
    <div className="mt-auto shrink-0 px-2 py-1.5 [&+div]:mt-0">
      <div className={cn("flex min-h-8 items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] leading-5", failed ? "bg-destructive/12 text-destructive" : "bg-worktree-sidebar-accent/70 text-worktree-sidebar-foreground")}>
        <I size={14} className={tone} />
        <span aria-live="polite" title={update.version && `Mates ${update.version}`} className="min-w-0 flex-1 truncate font-medium">{words}</span>
        <button type="button" aria-label={update.waiting && "Restart now"} onClick={() => void window.api.installUpdate?.().catch(complain)} className={cn(
          "inline-flex h-6 min-w-15 shrink-0 items-center justify-center rounded-md border px-2 text-xs font-medium whitespace-nowrap tabular-nums transition-colors", sideRing,
          failed ? "border-destructive/30" : "border-input bg-background text-foreground dark:bg-input/30",
          failed ? "hover:bg-destructive/12" : "hover:bg-accent dark:hover:bg-input/50",
        )}>{press}</button>
      </div>
    </div>
  );
}
