import { ConvexError, v } from "convex/values";
import { query, mutation, action, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import bcrypt from "bcryptjs";
import { internal } from "../_generated/api";
import { requireActiveMember } from "../lib/auth";

// Generate a secure random API key
function generateApiKey(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = "csr_";
  while (result.length < 52) {
    // The last few of a byte's 256 values are left out, or the first letters would come more often.
    for (const byte of crypto.getRandomValues(new Uint8Array(64))) {
      if (byte < 248 && result.length < 52) result += chars[byte % chars.length];
    }
  }
  return result;
}

/**
 * The signed-in person, as an active owner or admin of the organization:
 * only they may see or change its keys (Settings > API keys is an admin
 * page). Who they are comes from their session, never from the request.
 */
async function requireKeyAdmin(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">) {
  const { user, membership } = await requireActiveMember(ctx, organizationId);
  if (membership.role !== "owner" && membership.role !== "admin") {
    throw new ConvexError("Only an owner or admin can manage API keys");
  }
  return user;
}

/** A key of the organization, for its admin to change. */
async function adminsKey(ctx: MutationCtx, organizationId: Id<"organizations">, apiKeyId: Id<"apiKeys">) {
  await requireKeyAdmin(ctx, organizationId);
  const apiKey = await ctx.db.get(apiKeyId);
  if (!apiKey || apiKey.organizationId !== organizationId) {
    throw new ConvexError("API key not found");
  }
  return apiKey;
}

// The caller is checked again where the key is written: an action's identity
// is passed in by the action itself (create), never by a client.
export const _createApiKey = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    keyHash: v.string(),
    keyPrefix: v.string(),
  },
  handler: async (ctx, { organizationId, name, keyHash, keyPrefix }) => {
    const user = await requireKeyAdmin(ctx, organizationId);
    return await ctx.db.insert("apiKeys", {
      organizationId,
      name,
      keyHash,
      keyPrefix,
      isActive: true,
      createdBy: user._id,
      createdAt: Date.now(),
      usageCount: 0,
    });
  },
});

/** Whether the signed-in person may manage the organization's keys; throws when not. */
export const _requireKeyAdmin = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireKeyAdmin(ctx, organizationId);
    return true;
  },
});

// Create a new API key (action because bcrypt uses setTimeout)
export const create = action({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
  },
  handler: async (ctx, { organizationId, name }): Promise<{ id: Id<"apiKeys">; apiKey: string; name: string; keyPrefix: string; createdAt: number; }> => {
    // Refused before the slow hash; checked again where the key is stored.
    await ctx.runQuery(internal.workspace.apiKeys._requireKeyAdmin, { organizationId });

    const apiKey = generateApiKey();
    const keyHash = await bcrypt.hash(apiKey, 12);
    const keyPrefix = apiKey.substring(0, 8);
    const apiKeyId: Id<"apiKeys"> = await ctx.runMutation(internal.workspace.apiKeys._createApiKey, {
      organizationId,
      name,
      keyHash,
      keyPrefix,
    });

    // Return the full key (this is the only time it will be shown)
    return {
      id: apiKeyId,
      apiKey,
      name,
      keyPrefix,
      createdAt: Date.now(),
    };
  },
});

// List API keys for an organization
export const list = query({
  args: {
    organizationId: v.id("organizations"),
  },
  handler: async (ctx, { organizationId }) => {
    await requireKeyAdmin(ctx, organizationId);
    const apiKeys = await ctx.db
      .query("apiKeys")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .collect();

    // Return safe data only (no hashes)
    return apiKeys.map((key) => ({
      id: key._id,
      name: key.name,
      keyPrefix: key.keyPrefix,
      isActive: key.isActive,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      usageCount: key.usageCount || 0,
    }));
  },
});

// Deactivate an API key
export const deactivate = mutation({
  args: {
    organizationId: v.id("organizations"),
    apiKeyId: v.id("apiKeys"),
  },
  handler: async (ctx, { organizationId, apiKeyId }) => {
    await adminsKey(ctx, organizationId, apiKeyId);
    await ctx.db.patch(apiKeyId, { isActive: false });
    return { success: true };
  },
});

/**
 * The active keys a presented key may be: those with its prefix. The
 * prefix holds only four random characters, so two keys can share it; the
 * caller compares the full key with each one's hash.
 */
export const _findApiKeysByPrefix = internalQuery({
  args: {
    keyPrefix: v.string(),
  },
  handler: async (ctx, { keyPrefix }) => {
    const candidates = await ctx.db
      .query("apiKeys")
      .withIndex("by_prefix", (q) => q.eq("keyPrefix", keyPrefix))
      .take(50);
    return candidates.filter((key) => key.isActive);
  },
});

// Internal mutation to update usage stats
export const _updateUsageStats = internalMutation({
  args: {
    apiKeyId: v.id("apiKeys"),
    usageCount: v.number(),
  },
  handler: async (ctx, { apiKeyId, usageCount }) => {
    await ctx.db.patch(apiKeyId, {
      lastUsedAt: Date.now(),
      usageCount: usageCount + 1,
    });
  },
});

// Validate an API key (action because bcrypt uses setTimeout)
export const validateKey = action({
  args: {
    apiKey: v.string(),
  },
  handler: async (ctx, { apiKey }): Promise<{ organizationId: Id<"organizations">; createdBy: Id<"users">; apiKeyId: Id<"apiKeys">; name: string; } | null> => {
    const candidates = await ctx.runQuery(internal.workspace.apiKeys._findApiKeysByPrefix, {
      keyPrefix: apiKey.substring(0, 8),
    });

    let apiKeyDoc: Doc<"apiKeys"> | null = null;
    for (const candidate of candidates) {
      if (await bcrypt.compare(apiKey, candidate.keyHash)) {
        apiKeyDoc = candidate;
        break;
      }
    }
    if (!apiKeyDoc) {
      return null;
    }

    // Update usage stats using internal mutation
    await ctx.runMutation(internal.workspace.apiKeys._updateUsageStats, {
      apiKeyId: apiKeyDoc._id,
      usageCount: apiKeyDoc.usageCount || 0,
    });

    // Return organization info and creator userId
    return {
      organizationId: apiKeyDoc.organizationId,
      createdBy: apiKeyDoc.createdBy,
      apiKeyId: apiKeyDoc._id,
      name: apiKeyDoc.name,
    };
  },
});

// Delete an API key permanently
export const deleteKey = mutation({
  args: {
    organizationId: v.id("organizations"),
    apiKeyId: v.id("apiKeys"),
  },
  handler: async (ctx, { organizationId, apiKeyId }) => {
    await adminsKey(ctx, organizationId, apiKeyId);
    await ctx.db.delete(apiKeyId);
    return { success: true };
  },
});
