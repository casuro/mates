import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { canReachMate } from "../lib/mateChannels";
import { isActiveMember } from "./index";
import { isLocked } from "./locked";

// The reach check against the database: who
// may find and contact a mate. One function behind find, invite and the
// dispatch guard; the rule itself is canReachMate.

/**
 * The mate when the caller may reach it, else null. The caller is a person
 * or one of their mates, named by the owner; a removed member reaches
 * nothing, and neither does anyone when the mate's owner has left.
 */
export async function reachableMate(
  ctx: QueryCtx | MutationCtx,
  caller: { organizationId: Id<"organizations">; ownerId: Id<"users"> },
  mateId: Id<"mates">,
): Promise<Doc<"mates"> | null> {
  const mate = await ctx.db.get(mateId);
  // One its owner has not allowed yet reaches nobody, and nobody it.
  if (!mate || isLocked(mate)) return null;
  const org = await ctx.db.get(mate.organizationId);
  if (!org) return null;
  if (!canReachMate(caller, mate, org)) return null;
  if (!(await isActiveMember(ctx, caller.organizationId, caller.ownerId))) return null;
  if (!(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) return null;
  return mate;
}
