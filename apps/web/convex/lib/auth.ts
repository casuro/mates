import { UserIdentity } from "convex/server";
import { GenericDataModel, GenericQueryCtx, GenericMutationCtx } from "convex/server";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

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
// ---------------------------------------------------------------------------
// Account helpers. An account is an `organizations` row: an organization,
// the only kind there is (everybody starts with one of their own). Each helper resolves the signed-in user from the Clerk subject and
// throws ConvexError so the reason reaches the browser.

export type DbAuthCtx = Pick<QueryCtx | MutationCtx, "auth" | "db">;

/** The signed-in Convex user. */
export async function authenticatedUser(ctx: DbAuthCtx): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("You must be signed in.");
  }
  const user = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
  if (!user) {
    throw new ConvexError("User not found. Sync the signed-in user first.");
  }
  return user;
}

async function membershipOf(ctx: DbAuthCtx, organizationId: Id<"organizations">, userId: Id<"users">) {
  return await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", organizationId).eq("userId", userId))
    .unique();
}

export const isAdminRole = (role: string) => role === "admin" || role === "owner";

/** The signed-in user's active membership in an account, whatever the role. */
export async function requireActiveMember(ctx: DbAuthCtx, organizationId: Id<"organizations">) {
  const user = await authenticatedUser(ctx);
  const membership = await membershipOf(ctx, organizationId, user._id);
  if (!membership || membership.status !== "active") {
    throw new ConvexError("Not authorized for this account");
  }
  return { user, membership };
}

/** An owner or admin of an organization. */
export async function requireOrganizationAdmin(ctx: DbAuthCtx, organizationId: Id<"organizations">) {
  const organization = await ctx.db.get(organizationId);
  if (!organization) {
    throw new ConvexError("Only organization admins can manage members");
  }
  const user = await authenticatedUser(ctx);
  const membership = await membershipOf(ctx, organizationId, user._id);
  if (!membership || membership.status !== "active" || !isAdminRole(membership.role)) {
    throw new ConvexError("Only organization admins can manage members");
  }
  return { organization, user, membership };
}

/**
 * Whoever may change an account's billing: an organization owner or
 * admin. Reading billing status only needs
 * requireActiveMember.
 */
export async function requireBillingAdmin(ctx: DbAuthCtx, organizationId: Id<"organizations">): Promise<Doc<"organizations">> {
  const user = await authenticatedUser(ctx);
  const organization = await ctx.db.get(organizationId);
  if (!organization) throw new ConvexError("Not authorized for this account");
  const membership = await membershipOf(ctx, organizationId, user._id);
  if (!membership || membership.status !== "active" || !isAdminRole(membership.role)) {
    throw new ConvexError("Not authorized for this account");
  }
  return organization;
}
