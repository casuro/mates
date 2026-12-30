import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireOrganizationAdmin } from "../lib/auth";
import { canonicalScope, dataScopes, isScope, levelFits, type Audience, type Level, type Scope } from "../lib/mateChannels";
import { audienceValidator, can, levelValidator, resolve, scopeValidator, type PolicyRow } from "../lib/matePolicy";
import { activeMember, isActiveMember, ownedMate } from "./index";

// The sharing policy against the database: the
// rows people and admins set, and the level a mate may share. The rule
// itself is lib/matePolicy.ts; everything here loads rows for it or writes
// them. Nothing here records a share: the tool that asks for a level writes
// the channel.share event with what it got.

function requireScope(scope: string): void {
  if (!isScope(scope)) throw new ConvexError(`"${scope}" is not a plugin that can be shared.`);
}

const AUDIENCES: readonly Audience[] = ["owner", "org_member"];

/** The rows the rule reads for one owner: the org's floors and the owner's own. */
export async function policyRowsFor(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  ownerId: Id<"users">,
): Promise<Doc<"mateSharingPolicies">[]> {
  const floors = await ctx.db
    .query("mateSharingPolicies")
    .withIndex("by_org_user", (q) => q.eq("organizationId", organizationId).eq("userId", undefined))
    .collect();
  const own = await ctx.db
    .query("mateSharingPolicies")
    .withIndex("by_org_user", (q) => q.eq("organizationId", organizationId).eq("userId", ownerId))
    .collect();
  return [...floors, ...own];
}

/**
 * The level a mate may share for a scope with an audience. A mate whose
 * owner is no longer an active member shares nothing, whatever the rows say.
 * For trusted code that already holds the mate row (the data tools).
 */
export async function levelForMate(
  ctx: QueryCtx | MutationCtx,
  mate: Doc<"mates">,
  scope: Scope,
  audience: Audience,
): Promise<Level> {
  if (!(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) return "none";
  const rows = await policyRowsFor(ctx, mate.organizationId, mate.ownerId);
  return can({ rows, ownerId: mate.ownerId, mateId: mate._id, scope, audience });
}

/** `Policy.can` for server code that has only the mate's id. A missing mate shares nothing. */
export const levelFor = internalQuery({
  args: { mateId: v.id("mates"), scope: scopeValidator, audience: audienceValidator },
  handler: async (ctx, { mateId, scope, audience }): Promise<Level> => {
    const mate = await ctx.db.get(mateId);
    if (!mate) return "none";
    return await levelForMate(ctx, mate, scope, audience);
  },
});

/** One cell of a policy table: scope x audience, and how its level comes about. */
export interface PolicyEntry {
  scope: Scope;
  audience: Audience;
  /** The admin's floor, when set. */
  floor: Level | null;
  /** What this row chose: the person's own level, or the mate's override. Null when unset. */
  choice: Level | null;
  /** What the mate may share once the floor applies. */
  effective: Level;
}

function entriesFor(rows: readonly PolicyRow[], ownerId: Id<"users">, mateId: Id<"mates"> | null, scopes: readonly Scope[]): PolicyEntry[] {
  const entries: PolicyEntry[] = [];
  for (const scope of scopes) {
    for (const audience of AUDIENCES) {
      const resolution = resolve({ rows, ownerId, mateId, scope, audience });
      entries.push({
        scope,
        audience,
        floor: resolution.floor,
        choice: mateId ? resolution.override : resolution.user,
        effective: resolution.level,
      });
    }
  }
  return entries;
}

/**
 * The signed-in person's policies in an org, for a settings page: their
 * own levels for all their mates, then each mate's overrides, with the
 * floor and the level that applies in every cell. Null for a non-member.
 */
export const mine = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return null;
    const rows = await policyRowsFor(ctx, organizationId, user._id);
    const mates = await ctx.db
      .query("mates")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .collect();
    // The plugins the person signed in to, in catalog order, plus any they set a level for before.
    const added = await ctx.db
      .query("matePlugins")
      .withIndex("by_owner_plugin", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .collect();
    const connected = new Set(added.filter((p) => p.status === "added").map((p) => p.pluginId));
    for (const row of rows) if (row.userId === user._id) connected.add(canonicalScope(row.scope));
    const scopes = dataScopes().filter((scope) => connected.has(scope));
    return {
      scopes,
      entries: entriesFor(rows, user._id, null, scopes),
      mates: mates.map((mate) => ({ mateId: mate._id, name: mate.name, entries: entriesFor(rows, user._id, mate._id, scopes) })),
    };
  },
});

async function upsert(
  ctx: MutationCtx,
  key: { organizationId: Id<"organizations">; userId?: Id<"users">; mateId?: Id<"mates">; scope: Scope; audience: Audience },
  level: Level | null,
): Promise<void> {
  const rows = await ctx.db
    .query("mateSharingPolicies")
    .withIndex("by_org_user", (q) => q.eq("organizationId", key.organizationId).eq("userId", key.userId))
    .collect();
  const existing = rows.find((row) => row.mateId === key.mateId && canonicalScope(row.scope) === canonicalScope(key.scope) && row.audience === key.audience);
  if (level === null) {
    if (existing) await ctx.db.delete(existing._id);
    return;
  }
  if (existing) await ctx.db.patch(existing._id, { level, updatedAt: Date.now() });
  else await ctx.db.insert("mateSharingPolicies", { ...key, level, updatedAt: Date.now() });
}

function requireFits(scope: Scope, level: Level | null): void {
  requireScope(scope);
  if (level !== null && !levelFits(scope, level)) {
    throw new ConvexError(`Free/busy is a calendar level; ${scope} can be none, summary, full or ask owner`);
  }
}

/**
 * The signed-in person sets what their mates share, for all of them or (with
 * a mateId) one. A null level removes the row, back to the default or the
 * person's own level. The choice is stored as made, even above an admin's
 * floor, and the floor applies when it is read; the level that applies is
 * returned so the page can say so.
 */
export const setPolicy = mutation({
  args: {
    organizationId: v.id("organizations"),
    mateId: v.optional(v.id("mates")),
    scope: scopeValidator,
    audience: audienceValidator,
    level: v.union(levelValidator, v.null()),
  },
  handler: async (ctx, { organizationId, mateId, scope, audience, level }): Promise<{ effective: Level }> => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");
    if (mateId) {
      const owned = await ownedMate(ctx, mateId);
      if (!owned || owned.mate.organizationId !== organizationId) throw new ConvexError("Not authorized");
    }
    requireFits(scope, level);
    await upsert(ctx, { organizationId, userId: user._id, mateId, scope: canonicalScope(scope), audience }, level);
    const rows = await policyRowsFor(ctx, organizationId, user._id);
    const resolution = resolve({ rows, ownerId: user._id, mateId: mateId ?? null, scope, audience });
    return { effective: resolution.level };
  },
});

/**
 * An admin sets the org's floor for a scope and audience: no mate in
 * the org shares more, whatever its owner chose. A null level removes it.
 */
export const setOrgFloor = mutation({
  args: {
    organizationId: v.id("organizations"),
    scope: scopeValidator,
    audience: audienceValidator,
    level: v.union(levelValidator, v.null()),
  },
  handler: async (ctx, { organizationId, scope, audience, level }) => {
    await requireOrganizationAdmin(ctx, organizationId);
    requireFits(scope, level);
    await upsert(ctx, { organizationId, scope: canonicalScope(scope), audience }, level);
  },
});
