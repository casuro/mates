// The vocabulary of Mates channels, shared by the
// directory, the policy engine and the room service. No server imports, so
// the tests and the Flue side can use it as it is.

import { PLUGINS, pluginById } from "./matePlugins";
import type { Id } from "../_generated/dataModel";

export type PrincipalKind = "user" | "agent";

/** A principal's id, stable across federation: never a bare row id. */
export type PrincipalId = string;

export function userPrincipal(organizationId: Id<"organizations">, userId: Id<"users">): PrincipalId {
  return `casuro:${organizationId}:user:${userId}`;
}

export function agentPrincipal(organizationId: Id<"organizations">, mateId: Id<"mates">): PrincipalId {
  return `casuro:${organizationId}:agent:${mateId}`;
}

/** The parts of a principal id, or null when it is not one of ours. */
export function parsePrincipal(
  id: string,
): { organizationId: Id<"organizations">; kind: "user"; userId: Id<"users"> } | { organizationId: Id<"organizations">; kind: "agent"; mateId: Id<"mates"> } | null {
  const match = /^casuro:([^:]+):(user|agent):([^:]+)$/.exec(id);
  if (!match) return null;
  const organizationId = match[1] as Id<"organizations">;
  return match[2] === "user"
    ? { organizationId, kind: "user", userId: match[3] as Id<"users"> }
    : { organizationId, kind: "agent", mateId: match[3] as Id<"mates"> };
}

/**
 * The parts of a mate's channel conversation id, `ch:<channelId>:ag:<mateId>`
 * (convex/mates/channelWake.ts channelConversationId), or null for any other
 * id: a mate's 1:1 conversation is its bare mates._id. Unchecked strings;
 * the caller normalizes them against their tables.
 */
export function parseChannelConversationId(id: string): { channelId: string; mateId: string } | null {
  const match = /^ch:([^:]+):ag:([^:]+)$/.exec(id);
  return match ? { channelId: match[1], mateId: match[2] } : null;
}

export type Discoverable = "owner" | "org";

/**
 * Whether a caller may find and contact a mate: the one predicate
 * behind find, invite and the dispatch guard, so a hidden mate cannot be
 * reached by guessing its id. The caller is a person or one of their mates,
 * named by its owner. Same owner always; otherwise the same org, the mate
 * set to "org", and the org not forced to owner-only.
 */
export function canReachMate(
  caller: { organizationId: Id<"organizations">; ownerId: Id<"users"> },
  mate: { organizationId: Id<"organizations">; ownerId: Id<"users">; discoverable?: Discoverable },
  org: { mateDiscoveryOwnerOnly?: boolean },
): boolean {
  if (caller.organizationId !== mate.organizationId) return false;
  if (caller.ownerId === mate.ownerId) return true;
  return mate.discoverable === "org" && !org.mateDiscoveryOwnerOnly;
}

export type ChannelType = "public" | "private" | "direct";

/** Power levels, the Matrix way. Agents are never above PARTICIPANT. */
export const POWER = { OWNER: 100, ADMIN: 50, PARTICIPANT: 10, OBSERVER: 0 } as const;

/** What an action needs. Invite is for users only (agents do not invite in v1). */
export const POWER_TO = { INVITE: 10, REMOVE: 50, SETTINGS: 100 } as const;

/**
 * A scope is a plugin the owner can sign in to:
 * its id in lib/matePlugins.ts. The three names
 * the first design used are read as the plugins they meant.
 */
export type Scope = string;

const LEGACY_SCOPES: Record<string, string> = { calendar: "google-calendar", email: "gmail", files: "google-drive" };

/** The plugin a scope names: a legacy name as the plugin it meant, anything else as it is. */
export function canonicalScope(scope: string): string {
  return LEGACY_SCOPES[scope] ?? scope;
}

/** The plugins that can be a scope: every one with a sign-in that gives a mate tools, in catalog order. */
export function dataScopes(): string[] {
  return PLUGINS.filter((plugin) => plugin.signIn === "mcp").map((plugin) => plugin.id);
}

/** Whether a scope names a plugin in the catalog (the policy mutations refuse any other). */
export function isScope(scope: string): boolean {
  return pluginById(canonicalScope(scope)) !== undefined;
}

/** A scope as people read it: the plugin's name. */
export function scopeName(scope: string): string {
  return pluginById(canonicalScope(scope))?.name ?? scope;
}

export type Audience = "owner" | "org_member";

export type Level = "none" | "free_busy" | "summary" | "full" | "ask_owner";

/**
 * Levels from least to most shared. `ask_owner` sits above `full`: it can
 * end in anything, so a floor below it caps it, and a floor of `ask_owner`
 * lets every level through.
 */
const LEVEL_ORDER: readonly Level[] = ["none", "free_busy", "summary", "full", "ask_owner"];

/** The more restrictive of two levels. */
export function mostRestrictive(a: Level, b: Level): Level {
  return LEVEL_ORDER.indexOf(a) <= LEVEL_ORDER.indexOf(b) ? a : b;
}

/** Whether a level is one a scope can have: free/busy is the calendar's alone. */
export function levelFits(scope: Scope, level: Level): boolean {
  return level !== "free_busy" || canonicalScope(scope) === "google-calendar";
}

/**
 * What a scope shares with an org member when nobody has set anything:
 * the calendar its free/busy, every other plugin "ask the owner", so a
 * newly connected plugin is reachable in a channel only with the owner's
 * yes each time.
 */
export function defaultOrgMemberLevel(scope: Scope): Level {
  return canonicalScope(scope) === "google-calendar" ? "free_busy" : "ask_owner";
}

/**
 * Event types. Outside a channel, refusals have their own, and so does
 * a mate's directory lookup (`directory.find`), which is also what its
 * discovery rate limit counts.
 */
export type ChannelEventType =
  | "channel.message"
  | "channel.member"
  | "channel.invite"
  | "channel.share"
  | "channel.approval"
  | "channel.policy"
  | "channel.report"
  | "channel.notify"
  | "channel.request"
  | "directory.find"
  | "directory.denied"
  | "dispatch.denied";

/** Limits. */
export const LIMITS = {
  CHANNELS_CREATED_PER_AGENT_PER_DAY: 10,
  OPEN_CHANNELS_PER_AGENT: 20,
  AGENT_TURNS_PER_HUMAN_MESSAGE: 8,
  MENTION_HOPS: 3,
  AGENT_ONLY_TURNS_PER_CHANNEL_PER_HOUR: 10,
  DISCOVERY_QUERIES_PER_AGENT_PER_HOUR: 60,
  APPROVAL_TTL_MS: 24 * 60 * 60 * 1000,
  /** How long a woken mate counts as at work without answering. */
  WORKING_MS: 3 * 60 * 1000,
} as const;
