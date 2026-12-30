"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { SettingsCard, SettingsNote, SettingsRow, SettingsSection, SettingsStat } from "@/components/settings/kit";

// Settings > Mates, for an admin:
// the requests mates are carrying between people, where each
// stands, how long answers take, and any wake that could not be delivered.

const WAITING: Record<string, string> = { owner: "waiting on its owner", asker: "waiting on whoever asked", child: "waiting on another mate" };

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function MateRequestsSection({ organizationId }: { organizationId: Id<"organizations"> }) {
  const overview = useQuery(api.mates.requests.adminOverview, { organizationId });
  if (!overview) return null;
  const { counts } = overview;
  if (counts.open + counts.answered + counts.unanswered === 0 && overview.undelivered.length === 0) return null;
  return (
    <SettingsSection label="Requests between people">
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SettingsStat label="Open" value={counts.open} />
        <SettingsStat label="Answered" value={counts.answered} />
        <SettingsStat label="Not answered" value={counts.unanswered} caption="declined, expired or failed" />
        <SettingsStat label="Typical answer" value={counts.medianMinutes === null ? "-" : `${counts.medianMinutes} min`} />
      </div>
      {overview.open.length + overview.recent.length > 0 ? (
        <SettingsCard>
          {[...overview.open, ...overview.recent].map((r) => (
            <SettingsRow
              key={r.requestId}
              title={
                <Link href={`/mates/channels/${r.channelId}`} className="hover:underline">
                  {r.asker} asked {r.person} <span className="font-normal text-casuro-dark/55">via {r.mate}</span>
                </Link>
              }
              description={
                <>
                  <span className="line-clamp-1">{r.question}</span>
                  <span className={r.late ? "line-clamp-2 text-destructive" : "line-clamp-2"}>
                    {r.outcome ?? (r.waitingOn ? WAITING[r.waitingOn] : r.state === "submitted" ? "sent" : "being worked on")}
                    {r.late ? " · past due, closing on the next sweep" : ""} · {when(r.updatedAt)}
                  </span>
                </>
              }
            />
          ))}
        </SettingsCard>
      ) : null}
      {overview.undelivered.length > 0 && (
        <div className="mt-3">
          <SettingsSection label="Wakes not delivered this week">
            <SettingsCard>
              {overview.undelivered.map((d) => (
                <SettingsRow key={d.deliveryId} title={`${d.mate}: ${d.type}`} description={`${d.attempts} tries, last error: ${d.error || "unknown"} · ${when(d.createdAt)}`} />
              ))}
            </SettingsCard>
          </SettingsSection>
        </div>
      )}
      {overview.open.length === 0 && overview.recent.length === 0 && overview.undelivered.length === 0 && <SettingsNote>No requests yet.</SettingsNote>}
    </SettingsSection>
  );
}
