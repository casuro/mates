import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { requireAppManager } from "./access";

// The people invited into an app by email (microAppMembers). Every active
// member of the app's organization may open it already; an invitation is
// how someone outside it, or an admin inside it, is named.
// The row is linked to the person's account the first time they come in
// (access.redeemHandoff).

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_MEMBERS = 500;
const role = v.union(v.literal("admin"), v.literal("member"));

export const listMembers = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    await requireAppManager(ctx, appId);
    const rows = await ctx.db
      .query("microAppMembers")
      .withIndex("by_app", (q) => q.eq("appId", appId))
      .take(MAX_MEMBERS);
    return rows.map(({ _id, email, role, userId, createdAt }) => ({ _id, email, role, joined: userId !== undefined, createdAt }));
  },
});

/** Invites an email, or changes the role of one already invited. */
export const invite = mutation({
  args: { appId: v.id("microApps"), email: v.string(), role },
  handler: async (ctx, { appId, email, role }) => {
    const { user } = await requireAppManager(ctx, appId);
    const address = email.trim().toLowerCase();
    if (!EMAIL.test(address) || address.length > 254) throw new ConvexError("That is not an email address");
    const existing = await ctx.db
      .query("microAppMembers")
      .withIndex("by_app_email", (q) => q.eq("appId", appId).eq("email", address))
      .unique();
    if (existing) {
      if (existing.role !== role) await ctx.db.patch(existing._id, { role });
      return existing._id;
    }
    const count = (
      await ctx.db
        .query("microAppMembers")
        .withIndex("by_app", (q) => q.eq("appId", appId))
        .take(MAX_MEMBERS)
    ).length;
    if (count >= MAX_MEMBERS) throw new ConvexError(`An app has at most ${MAX_MEMBERS} invited people`);
    return await ctx.db.insert("microAppMembers", {
      appId,
      email: address,
      role,
      invitedBy: user._id,
      createdAt: Date.now(),
    });
  },
});

export const removeMember = mutation({
  args: { appId: v.id("microApps"), memberId: v.id("microAppMembers") },
  handler: async (ctx, { appId, memberId }) => {
    await requireAppManager(ctx, appId);
    const row = await ctx.db.get(memberId);
    if (!row || row.appId !== appId) throw new ConvexError("Member not found");
    await ctx.db.delete(memberId);
    return null;
  },
});
