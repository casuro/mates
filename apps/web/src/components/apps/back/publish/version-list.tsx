"use client";

import { useState } from "react";
import { format } from "date-fns";
import { ArrowClockwise, ArrowCounterClockwise, CaretDown, CircleNotch } from "@phosphor-icons/react/ssr";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RELEASE_STATUS_LABELS, releaseInProgress, shortSha } from "../../logic";
import type { AppRelease } from "../../types";
import { ReleaseLog } from "./release-log";
import { SLAB } from "@/components/brand/corners";

// A row's own action (try again, restore): a small quiet pill beside the
// one yellow Publish button above.
export const ROW_ACTION =
  "h-7 gap-1.5 rounded-full bg-background px-2.5 text-xs font-medium text-casuro-dark shadow-none hover:bg-casuro-dark hover:text-casuro-dark-foreground [&_svg]:size-3.5 [&_svg]:text-current [&_svg]:opacity-60";

// Every version the app has had, newest first, as Casuro's tables are
// drawn (Settings > Models): one muted slab, no lines. A row is not
// itself pressable, so it does not light up; its buttons do. Each says which version it is, whether it is the
// one active, and when it was made; View logs opens what it printed while
// it was built and put live, with its commit under that. The one on its
// way is open from the start.
export function VersionList({
  releases,
  liveReleaseId,
  headCommit,
  releasing,
  onRetry,
  onRestore,
}: {
  /** Newest first. */
  releases: AppRelease[];
  liveReleaseId: string | null;
  headCommit: string | null;
  releasing: boolean;
  onRetry: (commit: string) => void;
  onRestore: (release: AppRelease) => void;
}) {
  const inProgress = releases.some((r) => releaseInProgress(r.status));
  const numberOf = new Map(releases.map((r) => [r._id, r.number]));
  // Which rows the reader opened or closed themselves; a version on its
  // way is open until they close it.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  if (releases.length === 0) {
    return (
      <p className="text-[13px] text-casuro-dark/55">
        {headCommit ? "Not published yet." : "Nothing to publish yet. Ask the builder for the app first."}
      </p>
    );
  }

  return (
    <ol className={cn(SLAB, "bg-casuro-muted px-2 py-1 text-[13px]")}>
      {releases.map((r) => {
        const isLive = r._id === liveReleaseId;
        const running = releaseInProgress(r.status);
        const canRollBack = !isLive && r.status === "superseded" && !inProgress;
        // Only the newest release, when it failed: an older failure has been answered since.
        const canRetry = r.status === "failed" && r._id === releases[0]._id && !inProgress && !r.rollbackOf;
        const restoredFrom = r.rollbackOf ? numberOf.get(r.rollbackOf) : undefined;
        // A version on its way shows its log as it comes, and one that
        // failed shows why, until the reader closes it.
        const open = toggled[r._id] ?? (running || (r.status === "failed" && r._id === releases[0]._id));
        return (
          <li key={r._id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-medium text-casuro-dark tabular-nums">Version {r.number}</span>
                  {isLive ? (
                    // The one visitors get.
                    <span className="rounded-md bg-casuro-green/15 px-1.5 py-0.5 text-[11px] leading-none font-medium text-casuro-green">
                      Active
                    </span>
                  ) : r.status === "failed" ? (
                    <span className="text-[12px] text-destructive">Failed</span>
                  ) : running ? (
                    <span className="flex items-center gap-1 text-[12px] text-casuro-dark">
                      <CircleNotch className="size-3 animate-spin" />
                      {RELEASE_STATUS_LABELS[r.status]}
                    </span>
                  ) : null}
                </div>
                <div className="mt-1 font-mono text-[11px] text-casuro-dark/75">
                  <time
                    dateTime={new Date(r.createdAt).toISOString()}
                    title={new Date(r.createdAt).toLocaleString()}
                    className="tabular-nums"
                  >
                    {format(r.createdAt, "d MMM yyyy, HH:mm")}
                  </time>
                  {r.rollbackOf ? (restoredFrom ? ` · Restored from version ${restoredFrom}` : " · Restored") : ""}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {canRetry && (
                  // A failed version is usually fixed in a later one: when the
                  // builder has saved since, this publishes that, not the
                  // version that failed again.
                  <Button
                    variant="ghost"
                    className={ROW_ACTION}
                    onClick={() => onRetry(headCommit && headCommit !== r.commit ? headCommit : r.commit)}
                    disabled={releasing}
                  >
                    <ArrowClockwise />
                    {headCommit && headCommit !== r.commit ? "Publish latest" : "Try again"}
                  </Button>
                )}
                {canRollBack && (
                  <Button variant="ghost" className={ROW_ACTION} onClick={() => onRestore(r)}>
                    <ArrowCounterClockwise />
                    Restore
                  </Button>
                )}
                <Button
                  variant="ghost"
                  aria-expanded={open}
                  className={ROW_ACTION}
                  onClick={() => setToggled((current) => ({ ...current, [r._id]: !open }))}
                >
                  {open ? "Hide logs" : "View logs"}
                  <CaretDown className={cn("transition-transform duration-150", open && "rotate-180")} />
                </Button>
              </div>
            </div>
            {open && (
              <div className="pt-1">
                {r.status === "failed" && r.error && (
                  <p className="px-3 pb-2 text-[12px] break-words text-destructive">{r.error}</p>
                )}
                <ReleaseLog releaseId={r._id} running={running} />
                {/* The exact code this version was made from, for whoever wants it. */}
                <p className="px-3 pb-3 font-mono text-[11px] text-casuro-dark/75">Commit {shortSha(r.commit)}</p>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
