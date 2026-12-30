// The policy engine's rule: what a mate may
// share about its owner, for one scope, with one audience. Pure and
// synchronous, with no server imports: it writes nothing and asks no model,
// so the tool that calls it is the one place a share is recorded, and the
// tests and the Flue side can use it as it is.

import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { canonicalScope, defaultOrgMemberLevel, levelFits, mostRestrictive, type Audience, type Level, type Scope } from "./mateChannels";

// The rule's words as function arguments. They are here and not in mates/policy.ts because the files
// that take them and mates/policy.ts import each other, and an argument is read as its file loads.
/** A scope is a plugin id; the mutations check it names one (mates/policy.ts requireScope). */
export const scopeValidator = v.string();
export const audienceValidator = v.union(v.literal("owner"), v.literal("org_member"));
export const levelValidator = v.union(
  v.literal("none"),
  v.literal("free_busy"),
  v.literal("summary"),
  v.literal("full"),
  v.literal("ask_owner"),
);

/**
 * A mateSharingPolicies row as the rule reads it. No userId is the org's
 * floor; a userId with a mateId overrides that user's row for one mate.
 */
export interface PolicyRow {
  userId?: Id<"users">;
  mateId?: Id<"mates">;
  scope: Scope;
  audience: Audience;
  level: Level;
}

/**
 * What a scope shares with an audience when nobody has chosen: everything
 * with the owner (it is their own data), and the defaults with anyone else.
 */
export function defaultLevel(scope: Scope, audience: Audience): Level {
  return audience === "owner" ? "full" : defaultOrgMemberLevel(scope);
}

/**
 * A level the scope cannot have (free/busy anywhere but calendar) reads as
 * nothing. The mutations refuse to store one, so this only guards rows
 * written some other way.
 */
function fitted(scope: Scope, level: Level): Level {
  return levelFits(scope, level) ? level : "none";
}

/** The parts of the resolution, so a settings page can show why a level is what it is. */
export interface Resolution {
  /** The admin's floor for this scope and audience, when one is set. */
  floor: Level | null;
  /** The owner's own row, for all their mates. */
  user: Level | null;
  /** The owner's override for this one mate. */
  override: Level | null;
  /** What the mate may share: the choice, capped by the floor. */
  level: Level;
}

/**
 * Resolves org floor, then the owner's row, then the mate's override. The
 * nearest choice wins among the owner's (override, else user row, else the
 * default), and the floor caps it: the most restrictive of the two.
 * `rows` is the org's floor rows plus the owner's own; anything else in it
 * (another person's rows, another mate's override) is ignored. A null mateId
 * resolves the owner's own level, what any mate of theirs without an
 * override gets.
 */
export function resolve(input: {
  rows: readonly PolicyRow[];
  ownerId: Id<"users">;
  mateId: Id<"mates"> | null;
  scope: Scope;
  audience: Audience;
}): Resolution {
  const { rows, ownerId, mateId, scope, audience } = input;
  const wanted = canonicalScope(scope);
  const matching = rows.filter((row) => canonicalScope(row.scope) === wanted && row.audience === audience);
  const floorRow = matching.find((row) => row.userId === undefined && row.mateId === undefined);
  const userRow = matching.find((row) => row.userId === ownerId && row.mateId === undefined);
  const overrideRow = mateId === null ? undefined : matching.find((row) => row.userId === ownerId && row.mateId === mateId);
  const floor = floorRow ? fitted(scope, floorRow.level) : null;
  const user = userRow ? fitted(scope, userRow.level) : null;
  const override = overrideRow ? fitted(scope, overrideRow.level) : null;
  const choice = override ?? user ?? defaultLevel(scope, audience);
  return { floor, user, override, level: floor === null ? choice : mostRestrictive(floor, choice) };
}

/** `Policy.can`: the level a mate may share for one scope with one audience. */
export function can(input: {
  rows: readonly PolicyRow[];
  ownerId: Id<"users">;
  mateId: Id<"mates">;
  scope: Scope;
  audience: Audience;
}): Level {
  return resolve(input).level;
}

/** A channel member as the audience rule needs it: who they are, or whose mate. */
export type AudienceMember = { kind: "user"; userId: Id<"users"> } | { kind: "agent"; ownerId: Id<"users"> };

/**
 * Whom a mate is sharing with: `owner` when every member is its owner
 * or one of the owner's mates, otherwise `org_member`. Re-evaluated on every
 * share, since membership changes after a channel opens. No members at all
 * is not a room anyone vouched for, so it is `org_member`, never `owner`.
 */
export function audienceFor(members: readonly AudienceMember[], mateOwnerId: Id<"users">): Audience {
  if (members.length === 0) return "org_member";
  const ownersOnly = members.every((member) =>
    member.kind === "user" ? member.userId === mateOwnerId : member.ownerId === mateOwnerId,
  );
  return ownersOnly ? "owner" : "org_member";
}
