import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { requireServerSecret } from "../lib/serverSecret";

// One mate per site at a time on a person's computer
// (schema: mateSiteLeases).
// Mates share the computer's logins, so two of them on one site act on
// one account at once, and a site sees one person clicking in two places.
// Before each browser action the Flue host takes a short lease on the
// site's eTLD+1 for the mate; the action renews it, moving to another
// site gives the old one up, and the end of the turn gives up all of them.
// A lease nobody renews lapses on its own.

export const LEASE_MS = 2 * 60 * 1000;

/** Take or renew the lease on a site; `ok: false` while another mate holds it. */
export const acquire = mutation({
  args: { workspaceKey: v.string(), mateId: v.id("mates"), domain: v.string(), secret: v.string() },
  handler: async (ctx, { workspaceKey, mateId, domain, secret }) => {
    requireServerSecret(secret);
    const now = Date.now();
    const held = await ctx.db
      .query("mateSiteLeases")
      .withIndex("by_workspace_domain", (q) => q.eq("workspaceKey", workspaceKey).eq("domain", domain))
      .first();
    if (held && held.mateId !== mateId && held.expiresAt > now) return { ok: false, until: held.expiresAt };
    // A mate works on one site at a time: the one it leaves is free again.
    const mine = await ctx.db
      .query("mateSiteLeases")
      .withIndex("by_workspace_mate", (q) => q.eq("workspaceKey", workspaceKey).eq("mateId", mateId))
      .collect();
    for (const lease of mine) if (lease.domain !== domain) await ctx.db.delete(lease._id);
    if (held) await ctx.db.patch(held._id, { mateId, expiresAt: now + LEASE_MS });
    else await ctx.db.insert("mateSiteLeases", { workspaceKey, domain, mateId, expiresAt: now + LEASE_MS });
    return { ok: true, until: now + LEASE_MS };
  },
});

/** Give up every site the mate holds (its turn ended). */
export const release = mutation({
  args: { workspaceKey: v.string(), mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { workspaceKey, mateId, secret }) => {
    requireServerSecret(secret);
    const mine = await ctx.db
      .query("mateSiteLeases")
      .withIndex("by_workspace_mate", (q) => q.eq("workspaceKey", workspaceKey).eq("mateId", mateId))
      .collect();
    for (const lease of mine) await ctx.db.delete(lease._id);
    return mine.length;
  },
});
