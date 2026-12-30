"use client";

import { TABLE as KIT_TABLE, TABLE_HEAD_ROW, TABLE_ROW, TABLE_SLAB, TABLE_TD, TABLE_TH } from "@/components/settings/kit";
import { useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Id } from "../../../convex/_generated/dataModel";
import type { AuditCursor, AuditEntry, AuditKind } from "../../../convex/mates/channelAudit";
import { KIND_LABELS, channelLabel, describe, entryBody } from "./describe";

// A paged audit log as a table, newest first.
// Each page is its own live query, started from the cursor the page before
// it returns now, so when new events push rows across a page boundary the
// next page follows and nothing is skipped or shown twice. A page can come
// back short, or empty, when a filter is rare: the query stops after a
// fixed number of rows read, and "Show older" goes on from there.

/** What a feed filters by; each log takes the ones it knows. */
export type AuditFeedArgs = {
  organizationId: Id<"organizations">;
  mateId?: Id<"mates">;
  channelId?: Id<"mateChannels">;
  kinds?: AuditKind[];
};

/** A query that reads one page of a log from a cursor: ownerLog or adminLog. */
export type AuditPageQuery = FunctionReference<
  "query",
  "public",
  AuditFeedArgs & { cursor?: AuditCursor; limit?: number },
  { entries: AuditEntry[]; cursor: AuditCursor | null } | null
>;

// The admin tables' look, as Settings > Organization usage draws them: a soft slab, small
// spaced capitals over the columns, a row that lightens under the pointer.
// The tables are Settings' (components/settings/kit.tsx), under the names
// this module has always exported.
export const SLAB = TABLE_SLAB;
export const TABLE = KIT_TABLE;
export const HEAD_ROW = TABLE_HEAD_ROW;
export const TH = TABLE_TH;
export const ROW = TABLE_ROW;
export const TD = TABLE_TD;

/** Rows per page in the admin's paged tables. */
export const PAGE_ROWS = 10;

/**
 * Pages of a list, one at a time: where each page we have seen starts, so
 * Previous goes back to exactly that page and Next goes on from where the
 * current one ended. Reset by giving the table a `key` that changes with
 * its filters.
 */
export function usePager() {
  const [starts, setStarts] = useState<(AuditCursor | undefined)[]>([undefined]);
  const [index, setIndex] = useState(0);
  return {
    cursor: starts[index],
    page: index + 1,
    canPrevious: index > 0,
    previous: () => setIndex((i) => Math.max(0, i - 1)),
    next: (after: AuditCursor) => {
      setStarts((all) => [...all.slice(0, index + 1), after]);
      setIndex((i) => i + 1);
    },
  };
}

/** Previous and Next under a paged table, with the page it is on. */
export function Pager({
  page,
  canPrevious,
  onPrevious,
  next,
  onNext,
}: {
  page: number;
  canPrevious: boolean;
  onPrevious: () => void;
  next: AuditCursor | null | undefined;
  onNext: (after: AuditCursor) => void;
}) {
  if (!canPrevious && !next) return null;
  const button = "h-8 rounded-full bg-casuro-muted px-4 text-[13px] font-medium text-casuro-dark shadow-none hover:bg-casuro-dark/10";
  return (
    <div className="flex items-center justify-end gap-2 pt-1">
      <span className="mr-1 text-[12px] text-muted-foreground tabular-nums">Page {page}</span>
      <Button variant="secondary" disabled={!canPrevious} onClick={onPrevious} className={button}>
        Previous
      </Button>
      <Button variant="secondary" disabled={!next} onClick={() => next && onNext(next)} className={button}>
        Next
      </Button>
    </div>
  );
}

/** Rows of a table while its first page loads, as many columns as it has. */
export function SkeletonRows({ columns, rows = 4 }: { columns: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <tr key={i}>
          {Array.from({ length: columns }, (_, j) => (
            <td key={j} className="px-3 py-3">
              <Skeleton className={cn("h-3 rounded", j === 0 ? "w-20" : j === 1 ? "w-40" : "w-14")} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** A table's line when there is nothing in it. */
export function EmptyRow({ columns, text }: { columns: number; text: string }) {
  return (
    <tr>
      <td colSpan={columns} className="py-12 text-center text-[13px] text-muted-foreground">
        {text}
      </td>
    </tr>
  );
}

function FeedRows({ entries, onChannel }: { entries: AuditEntry[]; onChannel?: (channel: { id: Id<"mateChannels">; label: string }) => void }) {
  return (
    <>
      {entries.map((entry) => (
        <tr key={entry.id} className={ROW}>
          <td className={cn(TD, "whitespace-nowrap text-muted-foreground tabular-nums")} title={new Date(entry.at).toLocaleString()}>
            {formatDistanceToNow(entry.at, { addSuffix: true })}
          </td>
          {/* max-w-0: the description truncates rather than widening the slab. */}
          <td className={cn(TD, "max-w-0")}>
            <p className="leading-tight font-medium text-casuro-dark">{describe(entry)}</p>
            {entryBody(entry) && <p className="mt-0.5 line-clamp-2 text-[11px] leading-tight break-words text-muted-foreground">{entryBody(entry)}</p>}
          </td>
          <td className={cn(TD, "hidden whitespace-nowrap sm:table-cell")}>
            <span
              className={cn(
                "rounded-md px-1.5 py-0.5 text-[12px] font-medium",
                entry.kind === "refusal" ? "bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300" : "bg-background text-casuro-dark/70",
              )}
            >
              {entry.kind ? KIND_LABELS[entry.kind] : entry.type}
            </span>
          </td>
          <td className={cn(TD, "hidden max-w-40 sm:table-cell")}>
            {entry.channel && onChannel ? (
              <button
                type="button"
                onClick={() => entry.channel && onChannel({ id: entry.channel.id, label: channelLabel(entry) })}
                className="block max-w-full cursor-pointer truncate text-left text-casuro-dark underline-offset-2 hover:underline"
              >
                {channelLabel(entry)}
              </button>
            ) : (
              <span className="block truncate text-muted-foreground">{channelLabel(entry)}</span>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}

/**
 * The log as a table. Give it a `key` that changes with its filters, so a
 * new filter starts again from the newest page. With `onChannel`, a
 * channel's name narrows the log to it.
 */
export function AuditFeed({
  query,
  args,
  empty,
  onChannel,
  kindHeader,
}: {
  query: AuditPageQuery;
  /** The filters, without a cursor: the feed adds one per page. */
  args: AuditFeedArgs;
  empty: string;
  onChannel?: (channel: { id: Id<"mateChannels">; label: string }) => void;
  /** The Kind column's header: a filter, when the log can be narrowed by kind. */
  kindHeader?: React.ReactNode;
}) {
  const pager = usePager();
  const page = useQuery(query, { ...args, limit: PAGE_ROWS, ...(pager.cursor ? { cursor: pager.cursor } : {}) });
  const nothing = page === null || (page !== undefined && page.entries.length === 0 && pager.page === 1);

  return (
    <div className="space-y-3">
      <div className={SLAB}>
        <table className={TABLE}>
          <thead>
            <tr className={HEAD_ROW}>
              <th className={cn(TH, "w-px")}>When</th>
              <th className={cn(TH, "w-full")}>What happened</th>
              <th className={cn(TH, "hidden w-px sm:table-cell")}>{kindHeader ?? "Kind"}</th>
              <th className={cn(TH, "hidden w-px sm:table-cell")}>Where</th>
            </tr>
          </thead>
          <tbody>
            {page && <FeedRows entries={page.entries} onChannel={onChannel} />}
            {page === undefined && <SkeletonRows columns={4} />}
            {nothing && <EmptyRow columns={4} text={empty} />}
          </tbody>
        </table>
      </div>
      <Pager page={pager.page} canPrevious={pager.canPrevious} onPrevious={pager.previous} next={page?.cursor} onNext={pager.next} />

    </div>
  );
}
