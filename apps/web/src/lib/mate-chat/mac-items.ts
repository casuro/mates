// What was said to a mate on its owner's Mac while Casuro was out of reach,
// put into the chat where it was said. Those
// words are kept in Convex, beside Flue's log (convex/mates/macItems.ts),
// since Flue takes no message without running a turn. Here they become
// ordinary messages, so both chats draw them as they draw the rest.
//
// Only for drawing: whether the mate is busy, its latest reply and what a
// retry answers are read from Flue's own messages.

import type { FlueConversationMessage } from "@flue/sdk";

/** One item, as convex/mates/macItems.ts `list` gives it. */
export interface MacItem {
  itemId: string;
  deviceName: string;
  /** When it was said, in milliseconds. */
  at: number;
  role: "user" | "mate";
  text: string;
  /** The mate had prepared its copy to share. */
  share?: true;
}

/** The Mac a message was said on, or null for one of the conversation's own. Such a message takes no edit and no retry. */
export function macOf(message: Pick<FlueConversationMessage, "metadata">): string | null {
  const mac = message.metadata?.mac;
  return typeof mac === "string" ? mac : null;
}

function timeOf(message: FlueConversationMessage): number | null {
  const at = message.timestamp ? Date.parse(message.timestamp) : NaN;
  return Number.isNaN(at) ? null : at;
}

/** When the oldest loaded message was said, or null when none has a time. */
export function loadedSince(loaded: readonly FlueConversationMessage[]): number | null {
  for (const message of loaded) {
    const at = timeOf(message);
    if (at !== null) return at;
  }
  return null;
}

function asMessage(item: MacItem): FlueConversationMessage {
  const role = item.role === "user" ? "user" : "assistant";
  return {
    id: `mac:${item.itemId}`,
    role,
    purpose: role,
    display: "visible",
    timestamp: new Date(item.at).toISOString(),
    parts: [{ type: "text", text: item.text, state: "done" }],
    metadata: { mac: item.deviceName, ...(item.share ? { share: true } : {}) },
  };
}

/**
 * The conversation with the Macs' items in it, by time. `shown` is what is
 * left of `loaded` once the owner's edits are applied (./transcript): an
 * edit cuts what follows the message it replaces, and would take the items
 * with it. The conversation's own messages keep their order whatever their
 * times say. While older ones are still to be read (`hasOlder`), items from
 * before the loaded page wait for theirs.
 */
export function withMacItems(
  shown: FlueConversationMessage[],
  items: readonly MacItem[],
  { loaded, hasOlder }: { loaded: readonly FlueConversationMessage[]; hasOlder: boolean },
): FlueConversationMessage[] {
  const since = hasOlder ? (loadedSince(loaded) ?? Infinity) : -Infinity;
  const known = new Set<string>();
  const waiting = items
    .filter((item) => item.at >= since && !known.has(item.itemId) && known.add(item.itemId))
    .sort((a, b) => a.at - b.at);
  if (waiting.length === 0) return shown;

  // Messages on their way have no time yet: they are the newest there is.
  let timed = shown.length;
  while (timed > 0 && timeOf(shown[timed - 1]) === null) timed -= 1;

  const out: FlueConversationMessage[] = [];
  let next = 0;
  shown.forEach((message, i) => {
    const at = i < timed ? timeOf(message) : Infinity;
    while (at !== null && next < waiting.length && waiting[next].at < at) out.push(asMessage(waiting[next++]));
    out.push(message);
  });
  return [...out, ...waiting.slice(next).map(asMessage)];
}
