"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { avatarOf, type OwnAvatar } from "@/lib/own-avatar";
import { formatCredits, kindColor } from "@/lib/credit-kinds";
import {
  SettingsNote,
  SettingsSection,
  TABLE,
  TABLE_HEAD_ROW,
  TABLE_ROW,
  TABLE_SLAB,
  TABLE_TD,
  TABLE_TH,
} from "@/components/settings/kit";
import { UsageDisplay } from "../usage/usage-display";
import { CreditsByPerson } from "../usage/credits-by-person";

// Settings > Org usage: what the organization spent in the days chosen,
// as figures. Credits used and what they went on, the people who spent
// the most themselves, and the mates that spent the most; then every
// person, every mate, what each person has left, and the calls themselves.

const DAY = 24 * 60 * 60 * 1000;
const SPANS = [7, 30, 90] as const;
type Span = (typeof SPANS)[number];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

type MateLook = { name: string; deleted: boolean; shape: string | null; avatar?: OwnAvatar | null };

/** A mate's own face; a mate deleted since has none, so an empty ring stands in. */
function MateFace({ mate, size }: { mate: MateLook; size: number }) {
  if (mate.deleted) {
    return <span className="block shrink-0 rounded-full border border-dashed border-casuro-dark/25" style={{ width: size, height: size }} />;
  }
  return (
    <span className="flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={size} />
    </span>
  );
}

/** One figure of the summary: a small label, the number, and what explains it. */
function Kpi({ label, value, children }: { label: string; value?: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-[152px] min-w-0 flex-col rounded-xl border border-casuro-dark/10 bg-background p-4">
      <div className="text-[13px] leading-5 text-casuro-dark/55">{label}</div>
      {value !== undefined && (
        <div className="mt-1 text-[26px] leading-8 font-medium tracking-[-0.02em] text-casuro-dark tabular-nums">{value}</div>
      )}
      <div className="pt-3">{children}</div>
    </div>
  );
}

/** Parts of a whole as one thin bar, each part in its own colour. */
function SplitBar({ parts }: { parts: { key: string; credits: number; color: string }[] }) {
  const whole = parts.reduce((sum, p) => sum + p.credits, 0);
  return (
    <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-casuro-muted">
      {whole > 0 &&
        parts
          .filter((p) => p.credits > 0)
          .map((p) => (
            <div key={p.key} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${(p.credits / whole) * 100}%`, backgroundColor: p.color }} />
          ))}
    </div>
  );
}

function Legend({ items }: { items: { key: string; label: string; credits: number; color: string; whole: number }[] }) {
  return (
    <ul className="mt-2.5 space-y-1 text-[12px] leading-4">
      {items.map((item) => (
        <li key={item.key} className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-1.5 text-casuro-dark/70">
            <span className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: item.color }} />
            <span className="truncate">{item.label}</span>
          </span>
          <span className="shrink-0 text-casuro-dark tabular-nums">
            {formatCredits(item.credits)} <span className="text-casuro-dark/45">{share(item.credits, item.whole)}%</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OrgUsage({ organizationId }: { organizationId: Id<"organizations"> }) {
  const [span, setSpan] = useState<Span>(30);
  // Mates deleted since they spent are left out unless asked for.
  const [showDeleted, setShowDeleted] = useState(false);
  // The days end with today, cut at midnight UTC as the ledger's days are.
  // Fixed while the page is open, so the queries below keep one address.
  const [endAt] = useState(() => (Math.floor(Date.now() / DAY) + 1) * DAY);
  const days = { startAt: endAt - span * DAY, endAt };
  const summary = useQuery(api.billing.usage.breakdown, { organizationId, ...days });

  if (summary === null) return <SettingsNote>Org usage is for the organization&apos;s admins.</SettingsNote>;

  const total = summary?.total ?? 0;
  // People by what they spent themselves; their mates are the next card's.
  const topPeople = [...(summary?.people ?? [])].filter((p) => p.own > 0).sort((a, b) => b.own - a.own).slice(0, 3);
  // The mates that still exist: a deleted one has no name or face to show.
  const topMates = (summary?.mates ?? []).filter((m) => !m.deleted).slice(0, 3);
  const deletedMates = (summary?.mates ?? []).filter((m) => m.deleted).length;
  const mates = (summary?.mates ?? []).filter((m) => showDeleted || !m.deleted);

  return (
    <>
      <section>
        <div className="mb-3 flex items-center justify-end">
          <div className="inline-flex items-center rounded-full bg-casuro-muted p-0.5" role="group" aria-label="Days shown">
            {SPANS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={span === option}
                onClick={() => setSpan(option)}
                className={`cursor-pointer rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  span === option ? "bg-casuro-dark text-casuro-dark-foreground" : "text-casuro-dark hover:bg-casuro-dark/10"
                }`}
              >
                {option} days
              </button>
            ))}
          </div>
        </div>

        {summary === undefined ? (
          <div className="grid gap-3 md:grid-cols-3" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[152px] rounded-xl" />
            ))}
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            <Kpi label="Credits used" value={formatCredits(total)}>
              {summary.kinds.length > 0 ? (
                <>
                  <SplitBar parts={summary.kinds.map((k) => ({ key: k.kind, credits: k.credits, color: kindColor(k.kind) }))} />
                  <Legend items={summary.kinds.map((k) => ({ key: k.kind, label: k.kind, credits: k.credits, color: kindColor(k.kind), whole: total }))} />
                </>
              ) : (
                <p className="text-[12px] text-casuro-dark/55">Nothing used in these days.</p>
              )}
            </Kpi>

            <Kpi label="Top human spend">
              {topPeople.length > 0 ? (
                <ul className="space-y-2.5">
                  {topPeople.map((person) => (
                    <li key={person.userId} className="flex items-center gap-2.5">
                      <Avatar className="size-7">
                        {person.imageUrl && <AvatarImage src={person.imageUrl} alt="" />}
                        <AvatarFallback className="bg-casuro-dark/10 text-[10px] font-medium text-casuro-dark">{initials(person.name)}</AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-casuro-dark">{person.name}</span>
                      <span className="shrink-0 text-[13px] text-casuro-dark tabular-nums">
                        {formatCredits(person.own)} <span className="text-[12px] text-casuro-dark/45">{share(person.own, total)}%</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12px] text-casuro-dark/55">Nobody has spent credits themselves in these days.</p>
              )}
            </Kpi>

            <Kpi label="Top agent spend">
              {topMates.length > 0 ? (
                <ul className="space-y-2.5">
                  {topMates.map((mate) => (
                    <li key={mate.mateId} className="flex items-center gap-2.5">
                      <MateFace mate={mate} size={28} />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-casuro-dark">{mate.name}</span>
                      <span className="shrink-0 text-[13px] text-casuro-dark tabular-nums">
                        {formatCredits(mate.credits)} <span className="text-[12px] text-casuro-dark/45">{share(mate.credits, total)}%</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12px] text-casuro-dark/55">No mate has spent credits in these days.</p>
              )}
            </Kpi>
          </div>
        )}
        {summary?.truncatedAt && (
          <p className="mt-2 text-[12px] text-casuro-dark/55">
            These days hold more calls than are summed here; the figures cover the most recent ones.
          </p>
        )}
      </section>

      <SettingsSection label="People">
        <div className={TABLE_SLAB}>
          <table className={TABLE}>
            <thead>
              <tr className={TABLE_HEAD_ROW}>
                <th className={`${TABLE_TH} w-full`}>Person</th>
                <th className={`${TABLE_TH} text-right`}>Mates</th>
                <th className={`${TABLE_TH} text-right`}>Credits</th>
              </tr>
            </thead>
            <tbody>
              {(summary?.people ?? []).map((person) => (
                <tr key={person.userId} className={TABLE_ROW}>
                  <td className={`${TABLE_TD} max-w-0`}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Avatar className="size-6">
                        {person.imageUrl && <AvatarImage src={person.imageUrl} alt="" />}
                        <AvatarFallback className="bg-casuro-dark/10 text-[10px] font-medium text-casuro-dark">{initials(person.name)}</AvatarFallback>
                      </Avatar>
                      <span className="truncate font-medium text-casuro-dark">{person.name}</span>
                    </span>
                  </td>
                  <td className={`${TABLE_TD} text-right whitespace-nowrap text-casuro-dark tabular-nums`}>{person.mates}</td>
                  <td className={`${TABLE_TD} text-right font-medium whitespace-nowrap text-casuro-dark tabular-nums`}>{formatCredits(person.total)}</td>
                </tr>
              ))}
              {summary && summary.people.length === 0 && (
                <tr>
                  <td colSpan={3} className={`${TABLE_TD} py-6 text-center text-casuro-dark/55`}>Nobody has spent credits in these days.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </SettingsSection>

      <SettingsSection
        label="Mates"
        actions={
          deletedMates > 0 ? (
            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-casuro-dark/70">
              Show deleted mates
              <Switch
                checked={showDeleted}
                onCheckedChange={setShowDeleted}
                className="data-[state=checked]:bg-casuro-dark data-[state=unchecked]:bg-casuro-dark/15"
              />
            </label>
          ) : undefined
        }
      >
        <div className={TABLE_SLAB}>
          <table className={TABLE}>
            <thead>
              <tr className={TABLE_HEAD_ROW}>
                <th className={`${TABLE_TH} w-full`}>Mate</th>
                <th className={TABLE_TH}>Owner</th>
                <th className={`${TABLE_TH} text-right`}>Credits</th>
              </tr>
            </thead>
            <tbody>
              {mates.map((mate) => (
                <tr key={mate.mateId} className={TABLE_ROW}>
                  <td className={`${TABLE_TD} max-w-0`}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <MateFace mate={mate} size={24} />
                      <span className={`truncate font-medium ${mate.deleted ? "text-casuro-dark/55" : "text-casuro-dark"}`}>{mate.name}</span>
                    </span>
                  </td>
                  <td className={`${TABLE_TD} whitespace-nowrap text-casuro-dark/70`}>{mate.owner ?? "-"}</td>
                  <td className={`${TABLE_TD} text-right font-medium whitespace-nowrap text-casuro-dark tabular-nums`}>{formatCredits(mate.credits)}</td>
                </tr>
              ))}
              {summary && mates.length === 0 && (
                <tr>
                  <td colSpan={3} className={`${TABLE_TD} py-6 text-center text-casuro-dark/55`}>No mate has spent credits in these days.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </SettingsSection>

      <CreditsByPerson organizationId={organizationId} />

      <SettingsSection label="Every call">
        <UsageDisplay organizationId={organizationId} days={days} />
      </SettingsSection>
    </>
  );
}
