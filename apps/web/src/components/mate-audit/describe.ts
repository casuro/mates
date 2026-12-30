import { channelName } from "@/lib/mate-chat/channels";
import type { AuditEntry, AuditKind, AuditPrincipal } from "../../../convex/mates/channelAudit";
import { LEVEL_LABEL } from "../mates/mate-sharing";

// How an audit event reads to a person: one
// sentence per event, built from what the room service recorded. Shared by
// the owner's view and the admin's log.

/** The levels as mate settings name them, inside a sentence. */
export const LEVEL_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(LEVEL_LABEL).map(([level, label]) => [level, label.toLowerCase()]),
);

import { scopeName } from "../../../convex/lib/mateChannels";

export const KIND_LABELS: Record<AuditKind, string> = {
  share: "Shares",
  approval: "Approvals",
  refusal: "Refusals",
  report: "Reports",
  membership: "Members",
  lookup: "Lookups",
  policy: "Policy",
  message: "Messages",
};

const WAKE_REFUSALS: Record<string, string> = {
  unreachable: "it cannot be reached",
  turn_budget: "the message's 8 turns were spent",
  hourly_cap: "the channel's hourly turns were spent",
  mention_hops: "the mention chain was too long",
  credits: "the payer is out of credits",
};

const DIRECTORY_REFUSALS: Record<string, string> = {
  open_channel: "when opening a channel",
  invite: "when inviting",
  unreachable: "when looking it up",
};

/** A principal by name: a mate with its owner, a person as they are. */
export function principalLabel(p: AuditPrincipal | null): string {
  if (!p) return "someone";
  return p.kind === "agent" && p.ownerName ? `${p.name} (${p.ownerName}'s mate)` : p.name;
}

// A channel's name is one rule wherever channels are listed, shared with the
// iPhone app (lib/mate-chat/channels); exported from here as before.
export { channelName };

/** Where an event happened: a channel by its name, or outside any channel. */
export function channelLabel(entry: AuditEntry): string {
  return entry.channel ? channelName(entry.channel) : "Outside channels";
}

/** What a directory search asked for, from the query its event recorded as JSON. */
function searched(body: string | null): string | null {
  if (!body) return null;
  let query: unknown;
  try {
    query = JSON.parse(body);
  } catch {
    return null;
  }
  if (!query || typeof query !== "object") return null;
  const { text, tags, person } = query as { text?: unknown; tags?: unknown; person?: unknown };
  const parts = [
    typeof text === "string" && text ? `"${text}"` : "",
    Array.isArray(tags) && tags.length ? `mates tagged ${tags.filter((t) => typeof t === "string").join(", ")}` : "",
    typeof person === "string" && person ? `mates belonging to "${person}"` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/** The event's own text worth showing under its sentence: a lookup's query is in the sentence instead. */
export function entryBody(entry: AuditEntry): string | null {
  // A lookup's body is its query, and a rename's the new name: both are in the sentence already.
  return entry.type === "directory.find" || entry.type === "channel.policy" ? null : entry.body;
}

function what(entry: AuditEntry): string {
  const scope = entry.scope ? scopeName(entry.scope).toLowerCase() : "data";
  const at = entry.level ? `${scope} (${LEVEL_LABELS[entry.level] ?? entry.level})` : scope;
  // Which ability the share went through, when it did.
  return entry.ability ? `${at} via ${entry.ability}` : at;
}

/** The event as a sentence. */
export function describe(entry: AuditEntry): string {
  const sender = principalLabel(entry.sender);
  const target = principalLabel(entry.target);
  switch (entry.type) {
    case "channel.share":
      // A post the output check held back (step 7) is a share that did not happen.
      if (entry.reason === "output_check" || entry.reason === "output_check_failed") return `A message from ${sender} was held back`;
      return `${sender} shared ${what(entry)} with ${target}`;
    case "channel.approval":
      if (entry.reason === "approved") return `${sender} approved sharing ${what(entry)} with ${target}`;
      if (entry.reason === "denied") return `${sender} declined sharing ${what(entry)} with ${target}`;
      if (entry.reason === "expired") return `A request to share ${what(entry)} with ${target} expired unanswered`;
      return `${sender} asked its owner to share ${what(entry)} with ${target}`;
    case "directory.denied":
      return `${sender} could not reach ${target} ${DIRECTORY_REFUSALS[entry.reason ?? ""] ?? ""}`.trim();
    case "dispatch.denied":
      return `${target} was not woken for ${sender}: ${WAKE_REFUSALS[entry.reason ?? ""] ?? entry.reason ?? "refused"}`;
    case "channel.report":
      return `${sender} reported back to its owner`;
    case "channel.request":
      return entry.body ? `Request: ${entry.body}` : "Request updated";
    case "channel.notify":
      return `${sender} carried a word from the channel to ${target}`;
    case "channel.invite":
      return `${sender} invited ${target}`;
    case "channel.member": {
      const reason = entry.reason ?? "";
      if (reason === "leave") return `${target} left`;
      if (reason === "remove") return `${sender} removed ${target}`;
      if (reason === "observe") return `${target} is watching`;
      if (reason === "join") return `${target} joined`;
      if (reason.startsWith("power:")) return `${target} became a participant`;
      if (reason === "create" && entry.target?.id === entry.sender.id) return `${sender} opened the channel`;
      if (reason === "invite") return `${target} joined by invite`;
      return `${sender} added ${target}`;
    }
    case "directory.find": {
      if (entry.target) return `${sender} looked up ${target}`;
      const query = searched(entry.body);
      return query ? `${sender} searched for ${query}` : `${sender} searched the directory`;
    }
    case "channel.message":
      return `${sender} posted`;
    case "channel.policy":
      if (entry.reason === "renamed") return entry.body ? `${sender} renamed the channel to ${entry.body}` : `${sender} took the channel's name off`;
      if (entry.reason === "deleted") return `${sender} deleted the channel`;
      if (entry.reason === "described") return `${sender} changed what the channel is about`;
      return `${sender} changed the channel`;
    default:
      return `${sender}: ${entry.type}`;
  }
}
