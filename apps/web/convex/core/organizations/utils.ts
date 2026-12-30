import { query } from "../../_generated/server";
import { ConvexError, v } from "convex/values";

export const listForUser = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const user = identity
      ? await ctx.db
          .query("users")
          .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
          .first()
      : null;
    if (!user || user._id !== userId) {
      throw new ConvexError("Accounts may only be listed for the authenticated user");
    }
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    // Every membership, whatever its status: /auth/organization relies on an
    // invited or ATS-synced membership counting as belonging to the organization.
    const orgs = await Promise.all(memberships.map((membership) => ctx.db.get(membership.orgId)));
    return orgs.filter((organization) => organization !== null);
  },
});

/**
 * The account the browser's cookie selects, if the signed-in user may use
 * it; null otherwise, so the client reselects. The id arrives as a string:
 * a stale or malformed cookie must read as "no selection", not as a thrown
 * argument error that takes the whole app down.
 */
export const getSelectedAccount = query({
  args: { accountId: v.string() },
  handler: async (ctx, { accountId: rawAccountId }) => {
    const accountId = ctx.db.normalizeId("organizations", rawAccountId);
    if (!accountId) return null;
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .first();
    if (!user) return null;
    const organization = await ctx.db.get(accountId);
    if (!organization) return null;
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) => q.eq("orgId", accountId).eq("userId", user._id))
      .first();
    return membership?.status === "active" ? organization : null;
  },
});
