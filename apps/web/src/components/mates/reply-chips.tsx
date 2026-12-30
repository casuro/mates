"use client";

import { useMemo, type ComponentProps } from "react";
import { findAndReplace, type ReplaceFunction } from "mdast-util-find-and-replace";
import type { Root } from "mdast";
import type { PluggableList } from "unified";
import { CitationChip } from "./citations";
import { ChannelChip, MentionChip, type ChannelRef, type Mentionable } from "./channel-mentions";

// Markdown with chips: a mate's reply and a channel message name channels
// and people the way their owner does ("#heavy-discussion", "@Executive
// Assistant"), and both draw them as the same chips. The text stays
// markdown: a remark plugin turns each name that could be meant into a
// link carrying the reference, and the link component draws the chip,
// handing every other link on: a cited page's chip in a mate's reply, the
// markdown's own link elsewhere, opened in a new tab as a chat's links are.

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern for "<trigger><one of these names>" as a whole word, longest name first. */
function pattern(trigger: string, names: readonly string[], after: string): RegExp | null {
  const sorted = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escape(trigger)}(${sorted.map(escape).join("|")})(?![${after}])`, "giu");
}

/** The remark plugin: "#channel" and "@name" in the text become links that carry the reference. */
export function remarkChips({ channels, members }: { channels: readonly ChannelRef[]; members: readonly Mentionable[] }) {
  const byChannel = new Map(channels.map((c) => [c.title.toLowerCase(), c.channelId]));
  const byMember = new Map(members.map((m) => [m.name.toLowerCase(), m.id]));
  const link =
    (kind: "channel" | "member", ids: Map<string, string>): ReplaceFunction =>
    (match: string, name: string) => {
      const id = ids.get(name.toLowerCase());
      if (!id) return false;
      return { type: "link", url: "#", data: { hProperties: { "data-chip": `${kind}:${id}` } }, children: [{ type: "text", value: match }] };
    };
  const rules: [RegExp, ReplaceFunction][] = [];
  const channelPattern = pattern("#", channels.map((c) => c.title), "\\p{L}\\p{N}_-");
  if (channelPattern) rules.push([channelPattern, link("channel", byChannel)]);
  const memberPattern = pattern("@", members.map((m) => m.name), "\\p{L}\\p{N}_");
  if (memberPattern) rules.push([memberPattern, link("member", byMember)]);
  return function transform(tree: Root) {
    if (rules.length > 0) findAndReplace(tree, rules, { ignore: ["inlineCode", "link", "linkReference"] });
  };
}

/** What MarkdownText takes to draw the chips: spread onto it. */
export type MarkdownChips = { remarkPlugins: PluggableList; components: { a: (props: ComponentProps<"a">) => React.JSX.Element } };

/**
 * MarkdownText's props for drawing `channels` and `members` as chips
 * wherever a text part names them: a mate's reply (the channels it is in
 * and whom it can mention) or a channel message (the members it
 * mentioned). Memoized on both lists, so the markdown does not re-render
 * for nothing.
 */
export function useMarkdownWithChips(channels: readonly ChannelRef[], members: readonly Mentionable[]): MarkdownChips {
  return useMemo(() => {
    const byChannel = new Map(channels.map((c) => [c.channelId, c]));
    const byMember = new Map(members.map((m) => [m.id, m]));
    function ChipLink(props: ComponentProps<"a">) {
      const marker = (props as Record<string, unknown>)["data-chip"];
      if (typeof marker === "string") {
        // "<kind>:<id>", and an id is a principal, with colons of its own.
        const at = marker.indexOf(":");
        const kind = marker.slice(0, at);
        const id = marker.slice(at + 1);
        const channel = kind === "channel" ? byChannel.get(id) : undefined;
        if (channel) return <ChannelChip channel={channel} />;
        const member = kind === "member" ? byMember.get(id) : undefined;
        if (member) return <MentionChip who={member} />;
      }
      // A web link: a citation chip inside a reply's citations (./citations), the markdown's own link elsewhere.
      return <CitationChip href={props.href}>{props.children}</CitationChip>;
    }
    const remarkPlugins: PluggableList = [[remarkChips, { channels, members }]];
    return { remarkPlugins, components: { a: ChipLink } };
  }, [channels, members]);
}
