"use client";

import { mentionRanges } from "@/lib/mate-chat/channels";
import { tokenRanges } from "@/lib/mentions";
import { type ReactNode, useMemo } from "react";
import { Globe, LockSimple } from "@phosphor-icons/react/ssr";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";
import AIComposer, { type ComposerToken } from "@/components/kokonutui/ai-composer";
import { Face, type Who } from "./channel-face";
import { mateInk } from "./mate-avatar";

// Mentions in a channel: "@" in the composer
// offers the channel's members, and a mention reads as that member's chip,
// their face and name in their colour, in the composer and in what was
// said. The chip is drawn after Kokonut UI's inline citations
// (src/components/kokonutui/ai-citations.tsx): a small rounded pill set in
// the line, with a preview on hover.

/** A channel member who can be mentioned: who they are, by principal id. */
export type Mentionable = Who & { id: string };

/** The colour a member is written in: a mate's own ink; a person's, the page's. */
export function inkOf(who: Who): string | undefined {
  return who.kind === "agent" ? mateInk(who.look?.color) : undefined;
}

/** A tint of a member's colour, for the chip behind their name. */
function tintOf(who: Who, amount: number): string | undefined {
  const ink = inkOf(who);
  return ink ? `color-mix(in srgb, ${ink} ${amount}%, transparent)` : undefined;
}

/**
 * A mentioned member, in the line: their face and name in a pill, which
 * previews who they are on hover. `dark` is for a message in a dark bubble.
 */
export function MentionChip({ who, dark = false }: { who: Who; dark?: boolean }) {
  const ink = inkOf(who);
  return (
    <HoverCard openDelay={120} closeDelay={90}>
      <HoverCardTrigger asChild>
        <span
          className={cn(
            "inline-flex h-[22px] translate-y-[-1px] cursor-default items-center gap-1 rounded-md py-0 pr-1.5 pl-0.5 align-middle text-[0.92em] font-medium",
            dark ? "bg-casuro-dark-foreground/15 text-casuro-dark-foreground" : !ink && "bg-black/[0.06] text-casuro-dark",
          )}
          style={!dark && ink ? { color: ink, backgroundColor: tintOf(who, 14) } : undefined}
        >
          <Face who={who} size={18} />
          {who.name}
        </span>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-60 rounded-2xl p-3">
        <div className="flex items-center gap-2.5">
          <Face who={who} size={32} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-casuro-dark">
              {who.name}
              {who.you && <span className="font-normal text-muted-foreground"> (you)</span>}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{who.about ?? (who.kind === "agent" ? "A mate" : "A person")}</span>
          </span>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

/** Text with its mentions as chips, for a message that is not markdown (one's own). */
export function TextWithMentions({ text, members, dark = false }: { text: string; members: readonly Mentionable[]; dark?: boolean }) {
  const ranges = mentionRanges(text, members);
  const out: React.ReactNode[] = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) out.push(text.slice(cursor, r.start));
    out.push(<MentionChip key={r.start} who={r.member} dark={dark} />);
    cursor = r.end;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return <>{out}</>;
}

/** A channel as "#" names it: what it is called and who can see it. */
export type ChannelRef = { channelId: string; title: string; type: "public" | "private" | "direct" };

const CHANNEL_KIND: Record<ChannelRef["type"], string> = { public: "Public channel", private: "Private channel", direct: "Direct channel" };

/**
 * A named channel, in the line: its lock or globe and its name on a
 * casuro-muted pill, its kind on hover. On a dark bubble the pill is a
 * faint white one, as a member's; on a casuro-muted bubble (`onMuted`) it
 * is white, since its own colour would not show.
 */
export function ChannelChip({
  channel,
  dark = false,
  onMuted = false,
}: {
  channel: ChannelRef;
  dark?: boolean;
  onMuted?: boolean;
}) {
  const Icon = channel.type === "public" ? Globe : LockSimple;
  return (
    <HoverCard openDelay={120} closeDelay={90}>
      <HoverCardTrigger asChild>
        <span
          className={cn(
            "inline-flex h-[22px] translate-y-[-1px] cursor-default items-center gap-1 rounded-md py-0 pr-1.5 pl-1 align-middle text-[0.92em] font-medium",
            dark ? "bg-casuro-dark-foreground/15 text-casuro-dark-foreground" : onMuted ? "bg-background text-casuro-dark" : "bg-casuro-muted text-casuro-dark",
          )}
        >
          <Icon className="size-3.5" weight="bold" />
          {channel.title}
        </span>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-56 rounded-2xl p-3">
        <span className="flex items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-casuro-muted text-casuro-dark">
            <Icon className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-casuro-dark">{channel.title}</span>
            <span className="block text-xs text-muted-foreground">{CHANNEL_KIND[channel.type]}</span>
          </span>
        </span>
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * A message's text with what it names drawn as chips: "#channel" as a
 * channel, "@Name" as a person or mate. `dark` is for a dark bubble,
 * `onMuted` for a casuro-muted one (see ChannelChip).
 */
export function TextWithRefs({
  text,
  channels = [],
  members = [],
  dark = false,
  onMuted = false,
}: {
  text: string;
  channels?: readonly ChannelRef[];
  members?: readonly Mentionable[];
  dark?: boolean;
  onMuted?: boolean;
}) {
  const byChannel = new Map(channels.map((c) => [c.channelId, c]));
  const byMember = new Map(members.map((m) => [m.id, m]));
  const ranges = [
    ...tokenRanges(text, "#", channels.map((c) => ({ id: c.channelId, text: c.title, face: null }))).map((r) => ({ ...r, kind: "channel" as const })),
    ...tokenRanges(text, "@", members.map((m) => ({ id: m.id, text: m.name, face: null }))).map((r) => ({ ...r, kind: "member" as const })),
  ]
    .sort((a, b) => a.start - b.start)
    .filter((r, i, all) => i === 0 || r.start >= all[i - 1].end);
  const out: React.ReactNode[] = [];
  let cursor = 0;
  for (const r of ranges) {
    const channel = r.kind === "channel" ? byChannel.get(r.token.id) : undefined;
    const member = r.kind === "member" ? byMember.get(r.token.id) : undefined;
    if (!channel && !member) continue;
    if (r.start > cursor) out.push(text.slice(cursor, r.start));
    out.push(channel ? <ChannelChip key={r.start} channel={channel} dark={dark} onMuted={onMuted} /> : <MentionChip key={r.start} who={member!} dark={dark} />);
    cursor = r.end;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return <>{out}</>;
}

/**
 * The channel's composer: the one message box (Kokonut UI's AI Composer),
 * without attachments or a model. "@" offers the channel's members,
 * everyone but the one writing. `note` is the line on top of the box;
 * `noteKey` names it, so a different one fades in.
 */
export function MentionComposer({
  label,
  placeholder,
  members,
  onSend,
  note,
  noteKey,
}: {
  label: string;
  placeholder: string;
  members: readonly Mentionable[];
  onSend: (body: string) => Promise<boolean>;
  note?: ReactNode;
  noteKey?: string;
}) {
  const tokens = useMemo<ComposerToken[]>(
    () =>
      members
        .filter((m) => !m.you)
        .map((m) => ({ id: m.id, text: m.name, face: <Face who={m} size={20} />, ...(m.about ? { about: m.about } : {}), ...(inkOf(m) ? { ink: inkOf(m) } : {}) })),
    [members],
  );
  return (
    <AIComposer
      label={label}
      placeholder={placeholder}
      mentions={[{ char: "@", tokens, label: "Mention someone" }]}
      header={note}
      headerKey={noteKey}
      // A post is quick and nothing waits on it; false, a message that did
      // not go, hands it back to edit.
      onSubmit={({ text }) => onSend(text.trim())}
    />
  );
}
