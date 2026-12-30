"use client";

import { SettingsSearch } from "@/components/settings/kit";
import { useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { FilterMenu } from "@/components/ui/filter-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ProviderLogo, opticalSize } from "@/components/ai/provider-logo";
import { formatCredits, kindBadgeStyle } from "@/lib/credit-kinds";
import { UsageChart, type Window } from "./usage-chart";
import { SettingsNote } from "@/components/settings/kit";

// Where an organization's credits go: a year of them to zoom into, and
// the calls of the days in view beneath. Everything is in credits, the
// unit the plan is sold in.

const PAGE = 50;

const shortDateTime = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const SUBJECT_NOUN: Record<string, string> = { challenge: "Candidate", simulationInstance: "Episode", mate: "Mate", case: "Case", job: "Job" };
/** The model without its vendor prefix. */
const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);
const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

export function UsageDisplay({
  organizationId,
  mine = false,
  days,
}: {
  organizationId: Id<"organizations"> | null;
  /** One person's own usage (Settings > Usage): their rows only, and no "Who". */
  mine?: boolean;
  /**
   * The days to list, when the page picks them and draws its own summary
   * above (Settings > Org usage). Without it the chart is drawn here and
   * picks them.
   */
  days?: Window;
}) {
  const [charted, setWindow] = useState<Window | null>(null);
  const window = days ?? charted;
  const [kinds, setKinds] = useState<Set<string>>(() => new Set());
  const [people, setPeople] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState("");

  const timeline = useQuery(api.billing.usage.timeline, organizationId ? { organizationId, ...(mine ? { mine } : {}) } : "skip");
  const rows = usePaginatedQuery(
    api.billing.usage.events,
    organizationId && window
      ? {
          organizationId,
          ...(mine ? { mine } : {}),
          startAt: window.startAt,
          endAt: window.endAt,
          ...(kinds.size ? { kinds: [...kinds] } : {}),
          ...(people.size ? { userIds: [...people] as Id<"users">[] } : {}),
        }
      : "skip",
    { initialNumItems: PAGE },
  );

  if (organizationId && timeline === null) {
    return <SettingsNote>Usage is for the organization&apos;s admins.</SettingsNote>;
  }

  const toggle = (set: Set<string>, apply: (next: Set<string>) => void) => (id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    apply(next);
  };
  const needle = search.trim().toLowerCase();
  const shown = rows.results.filter(
    (r) => !needle || `${r.person ?? ""} ${r.site} ${r.subject ?? ""} ${r.model}`.toLowerCase().includes(needle),
  );
  const kindOptions = (timeline?.kinds ?? []).map((k) => ({ id: k, label: k }));
  const peopleOptions = (timeline?.people ?? []).map((p) => ({ id: p.userId, label: p.name }));

  return (
    <div className="space-y-4">
      {days ? null : timeline ? <UsageChart days={timeline.days} kinds={timeline.kinds} onWindow={setWindow} /> : <ChartSkeleton />}

      <SettingsSearch value={search} onChange={setSearch} />

      <div className="overflow-x-auto rounded-[22px] bg-casuro-muted px-2 py-1">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
              <th className="w-px px-3 py-2.5 font-medium whitespace-nowrap">When</th>
              {!mine && (
                <th className="w-px px-3 py-2.5 font-medium">
                  <FilterMenu label="Who" options={peopleOptions} selected={people} onToggle={toggle(people, setPeople)} />
                </th>
              )}
              <th className="w-full px-3 py-2.5 font-medium">What</th>
              <th className="hidden w-px px-3 py-2.5 font-medium sm:table-cell">
                <FilterMenu label="Kind" options={kindOptions} selected={kinds} onToggle={toggle(kinds, setKinds)} />
              </th>
              <th className="hidden w-px px-3 py-2.5 font-medium sm:table-cell">Model</th>
              <th className="w-px px-3 py-2.5 text-right font-medium">Credits</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="transition-colors hover:bg-background/60">
                <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground tabular-nums">{shortDateTime(r.occurredAt)}</td>
                {!mine && <td className="px-3 py-2">
                  {r.person ? (
                    <Avatar className="size-7" title={r.person}>
                      {r.imageUrl && <AvatarImage src={r.imageUrl} alt={r.person} />}
                      <AvatarFallback className="bg-casuro-dark/10 text-[10px] font-medium text-casuro-dark">{initials(r.person)}</AvatarFallback>
                    </Avatar>
                  ) : (
                    <span title="Organization" className="block size-7 rounded-full border border-dashed border-casuro-dark/20" />
                  )}
                </td>}
                {/* max-w-0: a cell will not shrink below its content unless
                    told, and the subject must truncate rather than widen
                    the slab. */}
                <td className="max-w-0 px-3 py-2.5">
                  <p className="truncate leading-tight font-medium text-casuro-dark">{r.site}</p>
                  {r.subject && (
                    <p className="truncate text-[11px] leading-tight text-muted-foreground">
                      {r.subjectType && SUBJECT_NOUN[r.subjectType] ? `${SUBJECT_NOUN[r.subjectType]} · ` : ""}
                      {r.subject}
                    </p>
                  )}
                </td>
                <td className="hidden px-3 py-2.5 whitespace-nowrap sm:table-cell">
                  <span className="rounded-md px-1.5 py-0.5 text-[12px] font-medium" style={kindBadgeStyle(r.kind)}>
                    {r.kind}
                  </span>
                </td>
                <td className="hidden px-3 py-2.5 whitespace-nowrap sm:table-cell" title={r.model}>
                  <span className="flex items-center gap-2 text-casuro-dark">
                    <ProviderLogo provider={r.vendor} size={opticalSize(r.vendor, 16)} />
                    <span className="max-w-[160px] truncate">{shortModel(r.model)}</span>
                  </span>
                </td>
                <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                  {r.credits !== null ? (
                    <span className="font-medium text-casuro-dark">{formatCredits(r.credits)}</span>
                  ) : (
                    <span className="text-muted-foreground/60">{r.status === "attempted" ? "settling" : r.status === "failed" ? "failed" : "—"}</span>
                  )}
                </td>
              </tr>
            ))}
            {(rows.status === "LoadingFirstPage" || !window) &&
              Array.from({ length: 8 }, (_, i) => (
                <tr key={i}>
                  <td className="px-3 py-3"><Skeleton className="h-3 w-24 rounded" /></td>
                  {!mine && <td className="px-3 py-3"><Skeleton className="h-3 w-20 rounded" /></td>}
                  <td className="px-3 py-3"><Skeleton className="h-3 w-28 rounded" /></td>
                  <td className="hidden px-3 py-3 sm:table-cell"><Skeleton className="h-3 w-14 rounded" /></td>
                  <td className="hidden px-3 py-3 sm:table-cell"><Skeleton className="h-3 w-24 rounded" /></td>
                  <td className="px-3 py-3"><Skeleton className="ml-auto h-3 w-8 rounded" /></td>
                </tr>
              ))}
            {window && rows.status !== "LoadingFirstPage" && shown.length === 0 && (
              <tr>
                <td colSpan={mine ? 5 : 6} className="py-12 text-center text-[13px] text-muted-foreground">
                  Nothing in these days
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {rows.status === "CanLoadMore" && (
        <div className="flex justify-center pt-1">
          <Button
            variant="secondary"
            onClick={() => rows.loadMore(PAGE)}
            className="h-9 rounded-full bg-casuro-muted px-5 text-[13px] font-medium text-casuro-dark shadow-none hover:bg-casuro-dark/10"
          >
            Show {PAGE} more
          </Button>
        </div>
      )}
    </div>
  );
}

// The chart's shape while it loads: the headline, the tabs, the legend
// and the plot, where they will be.
function ChartSkeleton() {
  return (
    <div className="px-1">
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-36 rounded" />
        <Skeleton className="h-8 w-56 rounded-lg" />
      </div>
      <div className="mt-4 flex gap-5">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-3 w-24 rounded" />
        ))}
      </div>
      <Skeleton className="mt-3 h-[300px] w-full rounded-xl" />
    </div>
  );
}
