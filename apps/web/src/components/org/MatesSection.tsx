"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { AuditFloor, AuditKind } from "../../../convex/mates/channelAudit";
import type { Level } from "../../../convex/lib/mateChannels";
import { FilterMenu } from "@/components/ui/filter-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  AuditFeed,
  EmptyRow,
  HEAD_ROW,
  PAGE_ROWS,
  Pager,
  ROW,
  SLAB,
  SkeletonRows,
  TABLE,
  TD,
  TH,
  usePager,
} from "@/components/mate-audit/audit-feed";
import { KIND_LABELS, channelName, principalLabel } from "@/components/mate-audit/describe";
import { canonicalScope, scopeName } from "../../../convex/lib/mateChannels";
import { AUDIENCE_LABEL, LEVEL_LABEL } from "@/components/mates/mate-sharing";
import { cn } from "@/lib/utils";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings/kit";
import { MateRequestsSection } from "./MateRequestsSection";

// Settings > Mates: whether people can find
// each other's mates and the most any mate shares, every channel in the
// organization, and everything that happened in them, drawn with
// Settings' kit. The
// queries are admin-only (convex/mates/channelAudit.ts); the switch and
// the floors are the directory's and the policy's own mutations.

type ChannelType = "public" | "private" | "direct";
type Channel = { id: Id<"mateChannels">; label: string };

const NO_FLOOR = "no_floor";
const TYPE_LABELS: Record<ChannelType, string> = { public: "Public", private: "Private", direct: "Direct" };
const ALL_KINDS = Object.keys(KIND_LABELS) as AuditKind[];

function errorText(error: unknown): string {
  if (error instanceof ConvexError) return typeof error.data === "string" ? error.data : "Something went wrong";
  return error instanceof Error ? error.message : "Something went wrong";
}

/** One of the page's sections, under Settings' small grey label. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <SettingsSection label={title}>
      {children}
    </SettingsSection>
  );
}

/** A filter of one: the column's menu, where picking the picked one clears it. */
function singleToggle<T extends string>(current: T | null, set: (next: T | null) => void) {
  return (id: string) => set(current === id ? null : (id as T));
}

// --- Discovery and sharing ---

/** The levels a floor can be for a scope: free/busy is calendar's alone; ask-owner only when already set. */
function floorOptions(cell: AuditFloor): Level[] {
  const levels: Level[] = ["none", ...(canonicalScope(cell.scope) === "google-calendar" ? (["free_busy"] as const) : []), "summary", "full"];
  return cell.floor === "ask_owner" ? [...levels, "ask_owner"] : levels;
}

function FloorSelect({ organizationId, cell }: { organizationId: Id<"organizations">; cell: AuditFloor }) {
  const setOrgFloor = useMutation(api.mates.policy.setOrgFloor);
  const [saving, setSaving] = useState(false);
  const change = async (value: string) => {
    setSaving(true);
    try {
      await setOrgFloor({
        organizationId,
        scope: cell.scope,
        audience: cell.audience,
        level: value === NO_FLOOR ? null : (value as AuditFloor["default"]),
      });
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Select value={cell.floor ?? NO_FLOOR} onValueChange={change} disabled={saving}>
      <SelectTrigger size="sm" className="h-8 w-[150px] rounded-full border-transparent bg-background text-[13px] shadow-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_FLOOR} className="text-muted-foreground">
          No limit
        </SelectItem>
        {floorOptions(cell).map((level) => (
          <SelectItem key={level} value={level}>
            {LEVEL_LABEL[level]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DiscoveryAndSharing({ organizationId }: { organizationId: Id<"organizations"> }) {
  const settings = useQuery(api.mates.channelAudit.adminSettings, { organizationId });
  const setOwnerOnly = useMutation(api.mates.directory.setOrgDiscoveryOwnerOnly);
  const [saving, setSaving] = useState(false);
  const toggle = async (ownerOnly: boolean) => {
    setSaving(true);
    try {
      await setOwnerOnly({ organizationId, ownerOnly });
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  const scopes = settings ? [...new Set(settings.floors.map((f) => f.scope))] : [];

  return (
    <Section title="Discovery and sharing">
      <div className="space-y-5">
        <SettingsCard>
          <SettingsRow
            title="Mates findable by their owner only"
            description="No one can open a channel with another person's mate. Mates already in channels stay."
          >
            <Switch
              id="mates-owner-only"
              aria-label="Mates findable by their owner only"
              checked={settings?.ownerOnly ?? false}
              disabled={saving || settings === undefined}
              onCheckedChange={toggle}
              className="shrink-0 data-[state=checked]:bg-casuro-dark data-[state=unchecked]:bg-casuro-dark/15"
            />
          </SettingsRow>
        </SettingsCard>

        <div className={SLAB}>
          <table className={TABLE}>
            <thead>
              <tr className={HEAD_ROW}>
                <th className={cn(TH, "w-full")}>Data</th>
                <th className={cn(TH, "w-px")}>{AUDIENCE_LABEL.owner}</th>
                <th className={cn(TH, "w-px")}>{AUDIENCE_LABEL.org_member}</th>
              </tr>
            </thead>
            <tbody>
              {settings === undefined && <SkeletonRows columns={3} rows={3} />}
              {scopes.map((scope) => (
                <tr key={scope} className="align-middle">
                  <td className={cn(TD, "font-medium text-casuro-dark")}>{scopeName(scope)}</td>
                  {(["owner", "org_member"] as const).map((audience) => {
                    const cell = settings?.floors.find((f) => f.scope === scope && f.audience === audience);
                    return (
                      <td key={audience} className={cn(TD, "py-1.5")}>
                        {cell && <FloorSelect organizationId={organizationId} cell={cell} />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Section>
  );
}

// --- Channels ---

type ChannelRow = NonNullable<FunctionReturnType<typeof api.mates.channelAudit.adminChannels>>["channels"][number];

function ChannelRows({ channels, onOpen }: { channels: ChannelRow[]; onOpen: (channel: Channel) => void }) {
  return (
    <>
      {channels.map((c) => {
        const label = channelName(c);
        return (
          <tr key={c.channelId} onClick={() => onOpen({ id: c.channelId, label })} className={cn(ROW, "cursor-pointer")}>
            <td className={cn(TD, "max-w-0")}>
              <p className="truncate leading-tight font-medium text-casuro-dark">{label}</p>
              {c.purpose && <p className="truncate text-[11px] leading-tight text-muted-foreground">{c.purpose}</p>}
            </td>
            <td className={cn(TD, "whitespace-nowrap")}>
              <span className="rounded-md bg-background px-1.5 py-0.5 text-[12px] font-medium text-casuro-dark/70">{TYPE_LABELS[c.type]}</span>
            </td>
            <td className={cn(TD, "hidden whitespace-nowrap text-casuro-dark sm:table-cell")}>{principalLabel(c.createdBy)}</td>
            <td className={cn(TD, "hidden whitespace-nowrap text-casuro-dark md:table-cell")}>{principalLabel(c.chargeTo)}</td>
            <td className={cn(TD, "whitespace-nowrap text-casuro-dark tabular-nums")}>
              {c.members}
              {c.moreMembers ? "+" : ""}
              <span className="text-muted-foreground"> · {c.agents} mates</span>
            </td>
            <td className={cn(TD, "hidden text-right whitespace-nowrap text-casuro-dark tabular-nums sm:table-cell")}>{c.events}</td>
            <td className={cn(TD, "whitespace-nowrap text-muted-foreground")} title={new Date(c.createdAt).toLocaleString()}>
              {formatDistanceToNow(c.createdAt, { addSuffix: true })}
            </td>
          </tr>
        );
      })}
    </>
  );
}

function Channels({ organizationId, onOpen }: { organizationId: Id<"organizations">; onOpen: (channel: Channel) => void }) {
  const [type, setType] = useState<ChannelType | null>(null);
  const typeOptions = (Object.keys(TYPE_LABELS) as ChannelType[]).map((t) => ({ id: t, label: TYPE_LABELS[t] }));
  const typeHeader = <FilterMenu label="Type" options={typeOptions} selected={new Set(type ? [type] : [])} onToggle={singleToggle(type, setType)} />;
  return (
    <Section title="Channels">
      {/* Keyed by the filter, so a new one starts again from the newest page. */}
      <ChannelTable key={type ?? "all"} organizationId={organizationId} type={type} typeHeader={typeHeader} onOpen={onOpen} />
    </Section>
  );
}

function ChannelTable({
  organizationId,
  type,
  typeHeader,
  onOpen,
}: {
  organizationId: Id<"organizations">;
  type: ChannelType | null;
  typeHeader: React.ReactNode;
  onOpen: (channel: Channel) => void;
}) {
  const pager = usePager();
  const page = useQuery(api.mates.channelAudit.adminChannels, {
    organizationId,
    limit: PAGE_ROWS,
    ...(type ? { type } : {}),
    ...(pager.cursor ? { cursor: pager.cursor } : {}),
  });
  return (
    <div className="space-y-3">
      <div className={SLAB}>
        <table className={TABLE}>
          <thead>
            <tr className={HEAD_ROW}>
              <th className={cn(TH, "w-full")}>Channel</th>
              <th className={cn(TH, "w-px")}>{typeHeader}</th>
              <th className={cn(TH, "hidden w-px sm:table-cell")}>Opened by</th>
              <th className={cn(TH, "hidden w-px md:table-cell")}>Pays</th>
              <th className={cn(TH, "w-px")}>Members</th>
              <th className={cn(TH, "hidden w-px text-right sm:table-cell")}>Events</th>
              <th className={cn(TH, "w-px")}>Opened</th>
            </tr>
          </thead>
          <tbody>
            {page && <ChannelRows channels={page.channels} onOpen={onOpen} />}
            {page === undefined && <SkeletonRows columns={7} />}
            {page && page.channels.length === 0 && pager.page === 1 && <EmptyRow columns={7} text="No channels yet" />}
          </tbody>
        </table>
      </div>
      <Pager page={pager.page} canPrevious={pager.canPrevious} onPrevious={pager.previous} next={page?.cursor} onNext={pager.next} />
    </div>
  );
}

// --- Activity ---

function Activity({
  organizationId,
  channel,
  onChannel,
}: {
  organizationId: Id<"organizations">;
  channel: Channel | null;
  onChannel: (channel: Channel | null) => void;
}) {
  const mates = useQuery(api.mates.channelAudit.adminMates, { organizationId });
  const [mateId, setMateId] = useState<Id<"mates"> | null>(null);
  const [kinds, setKinds] = useState<Set<AuditKind>>(() => new Set());
  const args = {
    organizationId,
    ...(mateId ? { mateId } : {}),
    ...(channel ? { channelId: channel.id } : {}),
    ...(kinds.size ? { kinds: [...kinds] } : {}),
  };
  const toggleKind = (id: string) =>
    setKinds((all) => {
      const next = new Set(all);
      if (next.has(id as AuditKind)) next.delete(id as AuditKind);
      else next.add(id as AuditKind);
      return next;
    });
  const mateOptions = (mates ?? []).map((m) => ({ id: m.mateId, label: `${m.name} · ${m.ownerName}` }));
  const kindOptions = ALL_KINDS.map((k) => ({ id: k, label: KIND_LABELS[k] }));

  return (
    <Section title="Activity">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <FilterMenu label="Mate" options={mateOptions} selected={new Set(mateId ? [mateId] : [])} onToggle={singleToggle(mateId, setMateId)} />
          {channel && (
            <span className="flex min-w-0 items-center gap-1 rounded-full bg-casuro-dark py-0.5 pr-0.5 pl-2.5 text-[11px] font-medium text-casuro-dark-foreground">
              <span className="truncate">{channel.label}</span>
              <button
                type="button"
                aria-label="Show every channel"
                onClick={() => onChannel(null)}
                className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-casuro-dark-foreground/70 hover:bg-casuro-dark-foreground/15 hover:text-casuro-dark-foreground"
              >
                <X weight="bold" className="size-2.5" />
              </button>
            </span>
          )}
        </div>
        <AuditFeed
          key={`${mateId ?? "all"}:${channel?.id ?? "all"}:${[...kinds].join(",")}`}
          query={api.mates.channelAudit.adminLog}
          args={args}
          empty="Nothing yet"
          onChannel={onChannel}
          kindHeader={<FilterMenu label="Kind" options={kindOptions} selected={kinds} onToggle={toggleKind} />}
        />
      </div>
    </Section>
  );
}

export function MatesSection({ organizationId }: { organizationId: Id<"organizations"> | null }) {
  const [channel, setChannel] = useState<Channel | null>(null);
  const activity = useRef<HTMLDivElement>(null);

  if (!organizationId) return null;

  // Opening a channel narrows the activity to it, and brings it into view.
  const openChannel = (c: Channel | null) => {
    setChannel(c);
    if (c) requestAnimationFrame(() => activity.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  return (
    <div className="space-y-6">
      <DiscoveryAndSharing organizationId={organizationId} />
      <Channels organizationId={organizationId} onOpen={openChannel} />
      <MateRequestsSection organizationId={organizationId} />
      <div ref={activity} className="scroll-mt-4">
        <Activity organizationId={organizationId} channel={channel} onChannel={openChannel} />
      </div>
    </div>
  );
}
