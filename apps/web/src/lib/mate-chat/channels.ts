// What a channel and the things that happen in it are called: its name, the
// one quiet line for an event that is not a message, who is at work, and
// why a mentioned mate was not woken. Pure, and shared with the iPhone app
// (README.md in this folder); each app draws the faces these lines name.

/**
 * A channel's name, the one rule wherever channels are listed: a direct
 * channel is who is in it, a named one is "#name".
 */
export function channelName(channel: { type: string; name: string | null; others?: readonly string[] }): string {
  // A direct channel goes by its members unless someone named it.
  if (channel.type === "direct" && !channel.name) return channel.others?.length ? channel.others.join(", ") : "Direct channel";
  return channel.name || "Untitled channel";
}

/** How long a woken mate that has not answered still shows as working (convex/lib/mateChannels.ts LIMITS.WORKING_MS). */
export const CHANNEL_WORKING_MS = 3 * 60 * 1000;

/** Lines by one sender within this long read as one block, under one name. */
export const CHANNEL_GROUP_MS = 5 * 60_000;

/** Who is at work, for the line on top of the message box. */
export function channelWorkingLine(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} is working…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are working…`;
  return `${names.length} mates are working…`;
}

/** Why a mate a message mentioned was not woken, to follow its name. */
export const CHANNEL_WAKE_REFUSED: Record<string, string> = {
  unreachable: "cannot be reached here",
  turn_budget: "has used the turns this message allows",
  hourly_cap: "has answered as often as it may this hour",
  mention_hops: "was mentioned too far down a chain",
  credits: "cannot run: there are no credits to pay for it",
};

/** How much of a sharing level each word means, by one name in a channel's lines and in Admin > Mates. */
export const SHARING_LEVEL_LABEL = {
  none: "Nothing",
  free_busy: "Free/busy",
  summary: "Summary",
  full: "Everything",
  ask_owner: "Ask the owner",
} as const;

/** What a line needs of a channel event. */
export interface ChannelEventLine {
  type: string;
  senderId: string;
  body?: string;
  attrs?: { targetId?: string; scope?: string; level?: string; reason?: string };
}

/** A line's words, with each member it names as a reference drawn as their face. */
export type ChannelLinePart = string | { member: string };

/**
 * One quiet line for whatever is not a message; null for what needs no
 * line. `scopeName` says what a share's scope is called (a plugin's name).
 */
export function describeChannelEvent(event: ChannelEventLine, scopeName: (scope: string) => string): ChannelLinePart[] | null {
  const sender = { member: event.senderId };
  const target = event.attrs?.targetId ? { member: event.attrs.targetId } : "someone";
  const scope = (event.attrs?.scope ? scopeName(event.attrs.scope) : "data").toLowerCase();
  const level = (SHARING_LEVEL_LABEL[event.attrs?.level as keyof typeof SHARING_LEVEL_LABEL] ?? event.attrs?.level ?? "").toLowerCase();
  const reason = event.attrs?.reason;
  switch (event.type) {
    case "channel.member": {
      const self = event.attrs?.targetId === event.senderId;
      if (reason === "create") return self ? [sender, "opened the channel"] : [sender, "added", target];
      // A person added to watch their mate has joined too.
      if (reason === "join" || reason === "observe") return [target, "joined the conversation"];
      if (reason === "invite") return [sender, "added", target];
      if (reason === "leave") return [target, "left"];
      if (reason === "remove") return [sender, "removed", target];
      // Watching to taking part is the post itself; it needs no line of its own.
      return null;
    }
    case "channel.share":
      // A mate's post the output check held back (step 7): the body says
      // what kind of detail it carried, never the text.
      if (reason === "output_check" || reason === "output_check_failed") {
        return ["A message from", sender, event.body ? `was held: ${event.body}` : "was held"];
      }
      return [sender, `shared ${scope} (${level}) with`, target];
    case "channel.approval":
      if (reason === "requested") return [sender, `asked its owner to share ${scope} (${level}) with`, target];
      if (reason === "approved") return [sender, `approved sharing ${scope} (${level}) with`, target];
      if (reason === "denied") return [sender, `declined to share ${scope} (${level}) with`, target];
      if (reason === "expired") return [`A request to share ${scope} (${level}) with`, target, "expired"];
      return [sender, "updated an approval"];
    case "channel.report":
      return [sender, "reported back to its owner's chat"];
    case "channel.request":
      // A request moving: the room service's one line.
      return event.body ? [sender, event.body] : null;
    case "channel.notify":
      // The words went to the owner's own conversation; here is the trace of it.
      return [sender, "told", target, `: ${event.body ?? ""}`];
    case "channel.policy":
      if (reason === "renamed") return [sender, `renamed the channel to ${event.body ?? ""}`];
      if (reason === "described") return [sender, "changed what the channel is about"];
      return [sender, "changed what is shared here"];
    default:
      return null;
  }
}

/** A line's words as plain text, names and all: what a screen reader hears. */
export function channelLineText(parts: readonly ChannelLinePart[], nameOf: (principalId: string) => string): string {
  return parts.map((part) => (typeof part === "string" ? part : nameOf(part.member))).join(" ");
}

/**
 * Whether an event gets a line at all: invites are followed by a "joined"
 * line, and going from watching to taking part is the post itself.
 */
export function channelEventShown(event: ChannelEventLine): boolean {
  return event.type !== "channel.invite" && !(event.type === "channel.member" && Boolean(event.attrs?.reason?.startsWith("power:")));
}

/** Where each member's "@Name" sits in a text, longest names first so "@Ada Lovelace" beats "@Ada". */
export function mentionRanges<M extends { name: string }>(text: string, members: readonly M[]): { start: number; end: number; member: M }[] {
  const byLength = [...members].filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
  const lower = text.toLowerCase();
  const found: { start: number; end: number; member: M }[] = [];
  for (let at = lower.indexOf("@"); at >= 0; at = lower.indexOf("@", at + 1)) {
    // An "@" inside a word (an email address) mentions nobody.
    if (at > 0 && /[\p{L}\p{N}_]/u.test(text.charAt(at - 1))) continue;
    const member = byLength.find((m) => {
      const end = at + 1 + m.name.length;
      return lower.startsWith(m.name.toLowerCase(), at + 1) && !/[\p{L}\p{N}_]/u.test(text.charAt(end));
    });
    if (!member) continue;
    found.push({ start: at, end: at + 1 + member.name.length, member });
    at += member.name.length;
  }
  return found;
}
