import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { activeMember } from "./index";
import { pluginById, pluginStatus } from "../lib/matePlugins";
import { unconfiguredOauthApps } from "../lib/oauthApps";
import type { Id } from "../_generated/dataModel";
import { unlinkTelegramForOwner } from "./telegram";

// The plugins an owner has added for their mates. The catalog itself is
// static (lib/matePlugins); these rows are only what has been turned on, so
// the browser can show the catalog immediately and mark what is already in.

export const list = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    const rows = await ctx.db
      .query("matePlugins")
      .withIndex("by_owner", (q) =>
        q.eq("organizationId", organizationId).eq("ownerId", user._id),
      )
      .collect();
    // A plugin with a sign-in is only really on once its owner has signed
    // in and the sign-in still works (mates/pluginConnections.ts); the
    // browser says so, and offers the sign-in, from this flag. A chat
    // plugin's row also carries the mate the owner picked to answer there.
    const connections = await ctx.db
      .query("matePluginConnections")
      .withIndex("by_owner_plugin", (q) =>
        q.eq("organizationId", organizationId).eq("ownerId", user._id),
      )
      .collect();
    const byPlugin = new Map(connections.map((c) => [c.pluginId, c]));
    return rows.map((row) => {
      const connection = byPlugin.get(row.pluginId);
      return { ...row, connected: row.status === "added" && !!connection, mateId: connection?.mateId };
    });
  },
});

/**
 * Plugins that sign in through a registered app this deployment holds no
 * credentials for: the browser shows them as Soon rather than offering a
 * Connect that can only fail.
 */
export const unconfigured = query({
  args: {},
  handler: async () => unconfiguredOauthApps(),
});

export const add = mutation({
  args: { organizationId: v.id("organizations"), pluginId: v.string() },
  handler: async (ctx, { organizationId, pluginId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");

    const plugin = pluginById(pluginId);
    if (!plugin) throw new ConvexError(`Unknown plugin: ${pluginId}`);
    const status = pluginStatus(plugin, new Set(unconfiguredOauthApps()));
    if (status === "soon") {
      throw new ConvexError(`${plugin.name} is not ready yet`);
    }

    const existing = await ctx.db
      .query("matePlugins")
      .withIndex("by_owner_plugin", (q) =>
        q
          .eq("organizationId", organizationId)
          .eq("ownerId", user._id)
          .eq("pluginId", pluginId),
      )
      .first();
    if (existing) return existing._id;

    // A plugin the owner still has to authorise goes in waiting, so the
    // browser can say so rather than pretending it works.
    return await ctx.db.insert("matePlugins", {
      organizationId,
      ownerId: user._id,
      pluginId,
      status: status === "needs_auth" ? "needs_auth" : "added",
      addedAt: Date.now(),
    });
  },
});

export const remove = mutation({
  args: { pluginRowId: v.id("matePlugins") },
  handler: async (ctx, { pluginRowId }) => {
    const row = await ctx.db.get(pluginRowId);
    if (!row) return;
    const user = await activeMember(ctx, row.organizationId as Id<"organizations">);
    if (!user || row.ownerId !== user._id) throw new ConvexError("Not authorized");
    if (row.pluginId === "telegram") {
      await unlinkTelegramForOwner(ctx, row.organizationId, row.ownerId);
      return;
    }
    await ctx.db.delete(pluginRowId);
    // Its sign-in goes with it: no tokens kept for a plugin that is off.
    const connection = await ctx.db
      .query("matePluginConnections")
      .withIndex("by_owner_plugin", (q) => q.eq("organizationId", row.organizationId).eq("ownerId", row.ownerId).eq("pluginId", row.pluginId))
      .first();
    if (connection) await ctx.db.delete(connection._id);
  },
});
