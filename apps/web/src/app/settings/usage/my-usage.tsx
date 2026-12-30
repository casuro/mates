"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import ActivityTerrain from "@/components/kokonutui/activity-terrain";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCredits } from "@/lib/credit-kinds";
import { SettingsNote, SettingsSection } from "@/components/settings/kit";
import { UsageDisplay } from "./usage-display";
import { AutoSavings } from "./auto-savings";

// Settings > Usage: how much of this period's credits the person looking
// has used, as a percentage with the number beside it; their last ninety
// days as a terrain of days (Kokonut UI's Activity Terrain); and the calls
// themselves. Everything here is their own (billing/usage.ts, `mine`).

const DAY = 24 * 60 * 60 * 1000;
/** The days the ledger's timeline holds, and so the terrain and the table. */
const DAYS = 90;

/** What a person has used of what they may draw on in the billing period, and which period that is. */
type Standing = { percentUsed: number; used: number; allowance: number | null; period: { start: number; end: number } | null };

const shortDay = (ms: number) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(ms));

function Used({ standing }: { standing: Standing | null | undefined }) {
  if (standing === undefined) return <Skeleton className="h-[104px] rounded-xl" />;
  if (standing === null) return null;
  const { percentUsed, used, allowance, period } = standing;
  return (
    <div className="rounded-xl border border-casuro-dark/10 bg-background p-4">
      {/* The percentage is of this billing period's credits, so the period is named. */}
      <div className="flex items-center justify-between gap-3 text-[13px] leading-5 text-casuro-dark/55">
        <span>Used this billing period</span>
        {period && (
          <span className="tabular-nums">
            {shortDay(period.start)} - {shortDay(period.end)}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-baseline gap-2.5">
        <span className="text-[26px] leading-8 font-medium tracking-[-0.02em] text-casuro-dark tabular-nums">
          {allowance === null ? formatCredits(used) : `${percentUsed}%`}
        </span>
        <span className="text-[14px] leading-5 text-casuro-dark/55 tabular-nums">
          {allowance === null ? "credits, with no cap" : `${formatCredits(used)} of ${formatCredits(allowance)} credits`}
        </span>
      </div>
      {allowance !== null && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-casuro-muted">
          <div
            className={`h-full rounded-full ${percentUsed >= 90 ? "bg-red-500" : percentUsed >= 70 ? "bg-amber-500" : "bg-casuro-dark"}`}
            style={{ width: `${Math.min(100, percentUsed)}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function MyUsage({ organizationId }: { organizationId: Id<"organizations"> }) {
  const mine = true;
  const timeline = useQuery(api.billing.usage.timeline, { organizationId, mine });
  // Each member has a wallet of their own.
  const wallets = useQuery(api.billing.creditOps.wallets, { organizationId });

  const standing: Standing | null | undefined =
    wallets === undefined
      ? undefined
      : (() => {
          const own = wallets?.wallets.find((w) => w.isYou);
          if (!own) return null;
          return {
            used: own.used,
            allowance: own.available === null ? null : own.used + Math.max(0, own.available),
            percentUsed: own.percentUsed,
            period: wallets?.period ?? null,
          };
        })();

  // The days end with today, cut at midnight UTC as the ledger's days are.
  // Fixed while the page is open, so the table's query keeps one address.
  const [endAt] = useState(() => (Math.floor(Date.now() / DAY) + 1) * DAY);
  const days = { startAt: endAt - DAYS * DAY, endAt };

  const terrain = useMemo(() => {
    if (!timeline) return null;
    const perDay = timeline.days.map((d) => Object.values(d.kinds).reduce((sum, credits) => sum + credits, 0));
    const last = timeline.days[timeline.days.length - 1]?.day ?? endAt - DAY;
    return { data: perDay, endDate: new Date(last).toISOString().slice(0, 10) };
  }, [timeline, endAt]);

  if (timeline === null) return <SettingsNote>You are not a member of this account.</SettingsNote>;

  return (
    <>
      {/* What was used, and beside it what Auto saved doing it. */}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Used standing={standing} />
        <AutoSavings organizationId={organizationId} mine={mine} />
      </div>

      {terrain ? (
        <ActivityTerrain data={terrain.data} endDate={terrain.endDate} title="Activity" unit={["credit", "credits"]} formatValue={formatCredits} bare />
      ) : (
        <Skeleton className="h-[380px] rounded-xl" />
      )}

      <SettingsSection label="Every call">
        <UsageDisplay organizationId={organizationId} mine={mine} days={days} />
      </SettingsSection>
    </>
  );
}
