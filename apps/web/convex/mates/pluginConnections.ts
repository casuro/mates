import { onPluginConnected } from "../missions/award";
import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { activeMember, isActiveMember } from "./index";
import { walletStanding } from "../billing/credits";
import { pluginById, type OauthTokens } from "../lib/matePlugins";
import { decryptSecret, encryptSecret } from "../lib/keycrypto";
import { exchangeMcpCode, needsRefresh, refreshMcpTokens, verifyMcpOauthSource } from "../lib/mcpOauth";
import { requireOauthAppConnection } from "../lib/oauthApps";
import { requireServerSecret } from "../lib/serverSecret";
import { isLocked } from "./locked";

// An owner's sign-in to a plugin: its remote MCP server, or the product's
// own OAuth app for a plugin with `signIn: "app"` (lib/matePlugins). The
// Next routes run the browser half of OAuth (discovery, registration, the
// redirect); the code comes here to be exchanged, and the tokens never
// leave Convex in the clear: the mate asks for a fresh access token by
// secret, per request.
//
// A direct app's row also says who signed in (`account`, the way that
// product's webhooks name a sender) and which mate answers there
// (`mateId`, chosen on the plugin card), so an inbound message resolves
// to a mate by the pair, with no link code: the sign-in already said who
// the person is.

const account = v.object({ teamId: v.string(), userId: v.string() });

/**
 * Refusals that mean the grant is gone rather than the network: RFC 6749's
 * word, and Slack's two. The plugin row goes back to needs_auth so the
 * owner is asked to sign in again instead of every call failing quietly.
 */
const REVOKED = new Set(["invalid_grant", "token_revoked", "invalid_refresh_token"]);

/** The provider's error code on a failed request, when it gave one. */
function errorCode(cause: unknown): string | undefined {
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

async function connectionFor(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, ownerId: Id<"users">, pluginId: string) {
  return await ctx.db
    .query("matePluginConnections")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId).eq("pluginId", pluginId))
    .first();
}

async function pluginRowFor(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, ownerId: Id<"users">, pluginId: string) {
  return await ctx.db
    .query("matePlugins")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId).eq("pluginId", pluginId))
    .first();
}

export const authorize = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");
    return user._id;
  },
});

export const store = internalMutation({
  args: {
    organizationId: v.id("organizations"), ownerId: v.id("users"), pluginId: v.string(),
    resource: v.string(), authorizationServer: v.string(), tokenEndpoint: v.string(), clientId: v.string(),
    encryptedAccessToken: v.string(), encryptedRefreshToken: v.optional(v.string()), expiresAt: v.optional(v.number()), scope: v.optional(v.string()),
    account: v.optional(account),
  },
  handler: async (ctx, args) => {
    // A callback that finishes after Remove must not switch the plugin back on.
    const plugin = await pluginRowFor(ctx, args.organizationId, args.ownerId, args.pluginId);
    if (!plugin) throw new ConvexError("Plugin was removed during sign-in");
    const existing = await connectionFor(ctx, args.organizationId, args.ownerId, args.pluginId);
    const sameAccount = !!existing?.account && !!args.account && existing.account.teamId === args.account.teamId && existing.account.userId === args.account.userId;
    const row = {
      ...args, connectedAt: Date.now(), refreshedAt: undefined, lastError: undefined,
      // The owner's choice of mate outlives a sign-in redone; the way back
      // to them only while it is the same account on the other side.
      mateId: existing?.mateId,
      dmChannelId: sameAccount ? existing?.dmChannelId : undefined,
    };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("matePluginConnections", row);
    // The plugin row goes from waiting to on.
    await ctx.db.patch(plugin._id, { status: "added", lastError: undefined });
    // Signing in to a plugin is a mission (convex/missions).
    await onPluginConnected(ctx, { userId: args.ownerId, organizationId: args.organizationId, pluginId: args.pluginId });
  },
});

/** The signed-in owner finishes a sign-in: the code becomes tokens, stored encrypted. */
export const completeOAuth = action({
  args: {
    organizationId: v.id("organizations"), pluginId: v.string(), code: v.string(), codeVerifier: v.string(), redirectUri: v.string(),
    clientId: v.string(), resource: v.string(), authorizationServer: v.string(), tokenEndpoint: v.string(),
  },
  handler: async (ctx, args) => {
    const plugin = pluginById(args.pluginId);
    const mcp = plugin?.signIn === "mcp" ? plugin.mcp : undefined;
    if (!plugin?.signIn || (plugin.signIn === "mcp" && !mcp)) throw new ConvexError("This plugin's sign-in is not available");
    // A registered app's sign-in must be to that app; any other is checked
    // against what the server publishes now. Either way the endpoints this
    // public action is handed are never trusted as they come.
    const app = plugin.oauthApp;
    const clientSecret = app ? requireOauthAppConnection(plugin, args) : undefined;
    const ownerId = await ctx.runQuery(internal.mates.pluginConnections.authorize, { organizationId: args.organizationId });
    if (mcp) await verifyMcpOauthSource(mcp, args);
    const tokens: OauthTokens = app?.direct && clientSecret
      ? await app.direct.exchange({ code: args.code, redirectUri: args.redirectUri }, { clientId: args.clientId, clientSecret })
      : await exchangeMcpCode({ tokenEndpoint: args.tokenEndpoint, resource: args.resource }, {
        clientId: args.clientId, code: args.code, verifier: args.codeVerifier, redirectUri: args.redirectUri,
        clientSecret, includeResource: app?.sendResource ?? true,
      });
    await ctx.runMutation(internal.mates.pluginConnections.store, {
      organizationId: args.organizationId, ownerId, pluginId: args.pluginId,
      resource: args.resource, authorizationServer: args.authorizationServer, tokenEndpoint: args.tokenEndpoint, clientId: args.clientId,
      encryptedAccessToken: await encryptSecret(tokens.accessToken),
      encryptedRefreshToken: tokens.refreshToken ? await encryptSecret(tokens.refreshToken) : undefined,
      expiresAt: tokens.expiresAt, scope: tokens.scope, account: tokens.account,
    });
  },
});

/** Which of the owner's mates answers messages that arrive through this plugin. */
export const setMate = mutation({
  args: { organizationId: v.id("organizations"), pluginId: v.string(), mateId: v.id("mates") },
  handler: async (ctx, { organizationId, pluginId, mateId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");
    const mate = await ctx.db.get(mateId);
    if (!mate || mate.ownerId !== user._id || mate.organizationId !== organizationId) throw new ConvexError("Not authorized");
    const connection = await connectionFor(ctx, organizationId, user._id, pluginId);
    if (!connection) throw new ConvexError("Sign in first");
    await ctx.db.patch(connection._id, { mateId });
  },
});

export const connectionForAgent = internalQuery({
  args: { mateId: v.id("mates"), pluginId: v.string() },
  handler: async (ctx, { mateId, pluginId }) => {
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("Mate not found");
    // A removed member's sign-ins stop with their membership, for every
    // plugin at once: this is the one read every token goes through.
    if (!(await isActiveMember(ctx, mate.organizationId, mate.ownerId)) || isLocked(mate)) return null;
    return await connectionFor(ctx, mate.organizationId, mate.ownerId, pluginId);
  },
});

// --- Called by a flue channel, never by a browser ---

/**
 * The mate a message from a product's user goes to: the owner whose
 * sign-in named that account, still a member, with the plugin on; the mate
 * they chose for it, or their only one. A DM's channel is remembered on
 * first sight as the way back to them.
 */
export const resolveForAgent = mutation({
  args: { secret: v.string(), pluginId: v.string(), teamId: v.string(), userId: v.string(), dmChannelId: v.optional(v.string()) },
  handler: async (ctx, { secret, pluginId, teamId, userId, dmChannelId }): Promise<
    { mateId: Id<"mates">; mateName: string } | { reason: "not_connected" | "needs_auth" | "no_mate" | "choose_mate" | "cannot_spend" }
  > => {
    requireServerSecret(secret);
    const row = await ctx.db
      .query("matePluginConnections")
      .withIndex("by_account", (q) => q.eq("pluginId", pluginId).eq("account.teamId", teamId).eq("account.userId", userId))
      .first();
    if (!row || !(await isActiveMember(ctx, row.organizationId, row.ownerId))) return { reason: "not_connected" };
    const plugin = await pluginRowFor(ctx, row.organizationId, row.ownerId, pluginId);
    if (plugin?.status !== "added") return { reason: "needs_auth" };
    const all = await ctx.db
      .query("mates")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", row.organizationId).eq("ownerId", row.ownerId))
      .collect();
    const mates = all.filter((m) => !isLocked(m));
    const mate = mates.find((m) => m._id === row.mateId) ?? (mates.length === 1 ? mates[0] : undefined);
    if (!mate) return { reason: mates.length ? "choose_mate" : "no_mate" };
    // A message here is a metered turn, held to the rule a send from the
    // web chat is (mates/index.ts sendTargetFor).
    const org = await ctx.db.get(row.organizationId);
    if (!org || !(await walletStanding(ctx, org, row.ownerId)).canSpend) return { reason: "cannot_spend" };
    if (dmChannelId && row.dmChannelId !== dmChannelId) await ctx.db.patch(row._id, { dmChannelId });
    return { mateId: mate._id, mateName: mate.name };
  },
});

export const rememberDmChannel = internalMutation({
  args: { connectionId: v.id("matePluginConnections"), dmChannelId: v.string() },
  handler: async (ctx, { connectionId, dmChannelId }) => {
    await ctx.db.patch(connectionId, { dmChannelId });
  },
});

export const recordRefresh = internalMutation({
  args: {
    connectionId: v.id("matePluginConnections"), encryptedAccessToken: v.optional(v.string()), encryptedRefreshToken: v.optional(v.string()),
    expiresAt: v.optional(v.number()), lastError: v.optional(v.string()),
    /** The grant is gone: send the plugin row back to needs_auth ... */
    needsAuth: v.optional(v.boolean()),
    /** ... but only if the row still holds the refresh token that failed; a refresh that lost a race to a concurrent one must not undo its result. */
    usedRefreshToken: v.optional(v.string()),
  },
  handler: async (ctx, { connectionId, needsAuth, usedRefreshToken, ...patch }) => {
    const row = await ctx.db.get(connectionId);
    if (!row) return;
    await ctx.db.patch(connectionId, { ...patch, ...(patch.encryptedAccessToken ? { refreshedAt: Date.now() } : {}) });
    if (!needsAuth || row.encryptedRefreshToken !== usedRefreshToken) return;
    const plugin = await pluginRowFor(ctx, row.organizationId, row.ownerId, row.pluginId);
    if (plugin) await ctx.db.patch(plugin._id, { status: "needs_auth", lastError: patch.lastError });
  },
});

/**
 * A usable access token for the owner's sign-in to one of the mate's
 * plugins, refreshed first when it is about to expire, or when the caller
 * says the one it holds was just refused (`refresh`: the provider's clock
 * beat ours, or a rotation elsewhere). Throws a ConvexError when there is
 * no sign-in or it cannot be refreshed. For trusted code only: the token
 * goes to the provider and nowhere else (the channel data tools in
 * mates/channelData.ts call it directly).
 */
export async function ownerAccessToken(ctx: ActionCtx, mateId: Id<"mates">, pluginId: string, refresh?: boolean): Promise<string> {
  const row: Doc<"matePluginConnections"> | null = await ctx.runQuery(internal.mates.pluginConnections.connectionForAgent, { mateId, pluginId });
  if (!row) throw new ConvexError(`${pluginId} is not connected for this mate's owner`);
  return await connectionAccessToken(ctx, row, pluginId, refresh);
}

export const connectionForMember = internalQuery({
  args: { organizationId: v.id("organizations"), ownerId: v.id("users"), pluginId: v.string() },
  handler: async (ctx, { organizationId, ownerId, pluginId }) => {
    // As connectionForAgent: a sign-in stops with its owner's membership.
    if (!(await isActiveMember(ctx, organizationId, ownerId))) return null;
    return await connectionFor(ctx, organizationId, ownerId, pluginId);
  },
});

/**
 * ownerAccessToken for a person rather than one of their mates: their own
 * sign-in in that organization, the same connection their mates use (an
 * app's GitHub copy, microApps/github.ts, reads it this way). Null when
 * they have not signed in; throws as ownerAccessToken when it cannot be
 * refreshed.
 */
export async function memberAccessToken(
  ctx: ActionCtx, organizationId: Id<"organizations">, ownerId: Id<"users">, pluginId: string, refresh?: boolean,
): Promise<string | null> {
  const row: Doc<"matePluginConnections"> | null = await ctx.runQuery(internal.mates.pluginConnections.connectionForMember, { organizationId, ownerId, pluginId });
  return row ? await connectionAccessToken(ctx, row, pluginId, refresh) : null;
}

async function connectionAccessToken(ctx: ActionCtx, row: Doc<"matePluginConnections">, pluginId: string, refresh?: boolean): Promise<string> {
  if (!refresh && !needsRefresh(row)) return await decryptSecret(row.encryptedAccessToken);
  const usedRefreshToken = row.encryptedRefreshToken;
  try {
    if (!usedRefreshToken) throw new Error("sign-in has expired; the owner needs to sign in again");
    // The row was written by `store` after completeOAuth checked its
    // endpoints, so a refresh trusts them rather than rediscovering them:
    // a hiccup in the server's metadata would otherwise cost the mate its
    // tools. A registered app's credentials are still required.
    const plugin = pluginById(pluginId);
    if (!plugin?.signIn) throw new Error("This plugin has no sign-in");
    const app = plugin.oauthApp;
    const clientSecret = app ? requireOauthAppConnection(plugin, row) : undefined;
    const refreshToken = await decryptSecret(usedRefreshToken);
    const tokens: OauthTokens = app?.direct && clientSecret
      ? await app.direct.refresh(refreshToken, { clientId: row.clientId, clientSecret })
      : await refreshMcpTokens({ tokenEndpoint: row.tokenEndpoint, resource: row.resource }, {
        clientId: row.clientId, refreshToken, clientSecret, includeResource: app?.sendResource ?? true,
      });
    await ctx.runMutation(internal.mates.pluginConnections.recordRefresh, {
      connectionId: row._id,
      encryptedAccessToken: await encryptSecret(tokens.accessToken),
      encryptedRefreshToken: tokens.refreshToken ? await encryptSecret(tokens.refreshToken) : undefined,
      expiresAt: tokens.expiresAt, lastError: undefined,
    });
    return tokens.accessToken;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "refresh failed";
    const code = errorCode(cause);
    await ctx.runMutation(internal.mates.pluginConnections.recordRefresh, {
      connectionId: row._id, lastError: message,
      needsAuth: !usedRefreshToken || (code !== undefined && REVOKED.has(code)), usedRefreshToken,
    });
    throw new ConvexError(`${pluginId} sign-in could not be refreshed: ${message}`);
  }
}

/**
 * ownerAccessToken for the flue mate, by secret, on every request it makes,
 * so a token never sits in the agent's state.
 */
export const tokenForAgent = action({
  args: { mateId: v.id("mates"), pluginId: v.string(), secret: v.string(), refresh: v.optional(v.boolean()) },
  handler: async (ctx, { mateId, pluginId, secret, refresh }): Promise<string> => {
    requireServerSecret(secret);
    return await ownerAccessToken(ctx, mateId, pluginId, refresh);
  },
});
