// Public auth queries - moved from root accessControl.ts
import { query } from "../../_generated/server";
import { v } from "convex/values";
import { getUserAccess, type UserAccess } from "./accessControl";

// Get current user's access status - used by client to determine if they can use the app
export const getUserAccessStatus = query({
  args: {},
  handler: async (ctx): Promise<UserAccess> => {
    return await getUserAccess(ctx);
  },
});

// Check if the current user has admin or owner role in the given organization
export const isOrgAdmin = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<boolean> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;

    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .first();
    if (!user) return false;

    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", organizationId).eq("userId", user._id)
      )
      .unique();

    if (!membership || membership.status !== "active") return false;

    return membership.role === "admin" || membership.role === "owner";
  },
});
