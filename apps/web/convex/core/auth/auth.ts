import { UserIdentity } from "convex/server";
import { GenericDataModel, GenericQueryCtx, GenericMutationCtx } from "convex/server";
import { Id } from "../../_generated/dataModel";

type AuthContext = GenericQueryCtx<GenericDataModel> | GenericMutationCtx<GenericDataModel>;

export async function requireClerkSession(ctx: AuthContext): Promise<UserIdentity> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("Clerk session required");
  }
  return identity;
}

export async function getCurrentUser(ctx: AuthContext, clerkId: string) {
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkId))
    .first();
}

export async function requireActiveOrgMembership(
  ctx: AuthContext, 
  orgId: Id<"organizations">, 
  clerkId: string
) {
  // 1. Require Clerk session (should be done before calling this)
  const user = await getCurrentUser(ctx, clerkId);
  if (!user) {
    throw new Error("User not found");
  }

  // 2. Check for active membership
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q: any) => q.eq("orgId", orgId).eq("userId", user._id))
    .unique();

  if (!membership || membership.status !== "active") {
    throw new Error("Active organization membership required");
  }

  return { user, membership };
}

export async function requireClerkSessionAndActiveOrgMembership(
  ctx: AuthContext,
  orgId: Id<"organizations">
) {
  const identity = await requireClerkSession(ctx);
  return await requireActiveOrgMembership(ctx, orgId, identity.subject || "");
}

export async function checkOrgPermission(
  ctx: AuthContext,
  orgId: Id<"organizations">,
  clerkId: string,
  requiredRole?: string[]
) {
  const { user, membership } = await requireActiveOrgMembership(ctx, orgId, clerkId);
  
  if (requiredRole && !requiredRole.includes(membership.role as string)) {
    throw new Error(`Role ${requiredRole.join(" or ")} required`);
  }

  return { user, membership };
}