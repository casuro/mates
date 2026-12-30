import { ConvexError, v } from "convex/values";
import { action, internalQuery, type ActionCtx } from "../_generated/server";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { isActiveMember } from "./index";
import { decryptSecret } from "../lib/keycrypto";
import { requireServerSecret } from "../lib/serverSecret";
import { slackApi, SlackApiError } from "../lib/slackApi";

// The Slack Web API for a mate, with the bot token its owner's sign-in
// holds (mates/pluginConnections.ts). The flue
// channel (apps/agents/flue/src/channels/slack.ts) relays a reply through
// sendMessage and offers the mate its two tools; who a message is from is
// resolved by team and user in pluginConnections.resolveForAgent, which is
// not Slack's own.

const PLUGIN = "slack";

/** Slack's answers meaning the token we hold is stale: one forced refresh, then the call again. */
const STALE = new Set(["token_expired", "invalid_auth"]);

async function call(ctx: ActionCtx, mateId: Id<"mates">, secret: string, method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const token = async (refresh?: boolean): Promise<string> =>
    await ctx.runAction(api.mates.pluginConnections.tokenForAgent, { mateId, pluginId: PLUGIN, secret, refresh });
  try {
    return await slackApi(method, await token(), args);
  } catch (cause) {
    if (!(cause instanceof SlackApiError)) throw cause;
    if (cause.code === "rate_limited") throw new ConvexError(`Slack rate limit; retry after ${cause.retryAfter} seconds`);
    // Our clock said the token was fine and Slack disagreed (skew, or a
    // rotation elsewhere): refresh once rather than lock the owner out. A
    // dead grant surfaces from the refresh itself, which marks the plugin.
    if (STALE.has(cause.code)) return await slackApi(method, await token(true), args);
    throw cause;
  }
}

async function connection(ctx: ActionCtx, mateId: Id<"mates">): Promise<Doc<"matePluginConnections">> {
  const row: Doc<"matePluginConnections"> | null = await ctx.runQuery(internal.mates.pluginConnections.connectionForAgent, { mateId, pluginId: PLUGIN });
  if (!row) throw new ConvexError("Slack is not connected for this mate's owner");
  return row;
}

/** The owner's DM with the app: learned from their first message, or opened now and remembered. */
async function ownerDm(ctx: ActionCtx, mateId: Id<"mates">, secret: string): Promise<string> {
  const row = await connection(ctx, mateId);
  if (row.dmChannelId) return row.dmChannelId;
  if (!row.account) throw new ConvexError("Slack sign-in did not say who the owner is; sign in again");
  const opened = await call(ctx, mateId, secret, "conversations.open", { users: row.account.userId });
  const id = (opened.channel as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string") throw new ConvexError("Slack did not open a conversation");
  await ctx.runMutation(internal.mates.pluginConnections.rememberDmChannel, { connectionId: row._id, dmChannelId: id });
  return id;
}

/** Post as the app: to a channel or DM id, in a thread when `threadTs` says so, or to the owner's DM when no channel is named. */
export const sendMessage = action({
  args: { mateId: v.id("mates"), secret: v.string(), text: v.string(), channel: v.optional(v.string()), threadTs: v.optional(v.string()) },
  handler: async (ctx, { mateId, secret, text, channel, threadTs }) => {
    requireServerSecret(secret);
    if (!text.trim()) throw new ConvexError("Nothing to send");
    const destination = channel ?? await ownerDm(ctx, mateId, secret);
    const posted = await call(ctx, mateId, secret, "chat.postMessage", { channel: destination, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
    return { channel: destination, ts: typeof posted.ts === "string" ? posted.ts : null };
  },
});

/**
 * The app's reaction on a message: eyes while the mate works on it, gone
 * when it has answered. A reaction is a courtesy, so "already there" and
 * "already gone" are not errors, and neither is a missing scope on an
 * older sign-in: the caller logs and moves on.
 */
export const react = action({
  args: { mateId: v.id("mates"), secret: v.string(), channel: v.string(), ts: v.string(), name: v.string(), on: v.boolean() },
  handler: async (ctx, { mateId, secret, channel, ts, name, on }) => {
    requireServerSecret(secret);
    try {
      await call(ctx, mateId, secret, on ? "reactions.add" : "reactions.remove", { channel, timestamp: ts, name });
    } catch (cause) {
      if (cause instanceof SlackApiError && (cause.code === "already_reacted" || cause.code === "no_reaction")) return;
      throw cause;
    }
  },
});

/**
 * A reply that appears as it is written (chat.startStream, appendStream,
 * stopStream), as chunks: `markdown_text` for the words and `task_update`
 * for the steps Slack draws as a timeline above them. Slack shows its
 * working indicator while the stream is open and renders the Markdown
 * when it closes. `start` returns the ts of the growing message; the other
 * ops name it. The recipient is the owner, whose id the sign-in recorded.
 * A refusal reaches the caller as its Slack error code.
 */
export const stream = action({
  args: {
    mateId: v.id("mates"), secret: v.string(),
    op: v.union(v.literal("start"), v.literal("append"), v.literal("stop")),
    channel: v.string(), threadTs: v.optional(v.string()), ts: v.optional(v.string()), chunks: v.optional(v.array(v.any())),
  },
  handler: async (ctx, { mateId, secret, op, channel, threadTs, ts, chunks }): Promise<{ ts: string | null }> => {
    requireServerSecret(secret);
    try {
      if (op === "start") {
        const row = await connection(ctx, mateId);
        if (!row.account) throw new ConvexError("Slack sign-in did not say who the owner is; sign in again");
        const started = await call(ctx, mateId, secret, "chat.startStream", {
          channel, recipient_team_id: row.account.teamId, recipient_user_id: row.account.userId, task_display_mode: "timeline",
          ...(threadTs ? { thread_ts: threadTs } : {}), ...(chunks?.length ? { chunks } : {}),
        });
        return { ts: typeof started.ts === "string" ? started.ts : null };
      }
      if (!ts) throw new ConvexError("A stream to continue needs its ts");
      await call(ctx, mateId, secret, op === "append" ? "chat.appendStream" : "chat.stopStream", { channel, ts, ...(chunks?.length ? { chunks } : {}) });
      return { ts };
    } catch (cause) {
      if (cause instanceof SlackApiError) throw new ConvexError(cause.code);
      throw cause;
    }
  },
});

/**
 * A picture into a channel or DM, as Slack's three-step upload: ask for an
 * upload URL, put the bytes there, then complete the upload naming where
 * it goes and the words under it. Bytes arrive base64 (a screenshot is a
 * few hundred KB; a Convex argument may be 16 MB).
 */
export const uploadImage = action({
  args: { mateId: v.id("mates"), secret: v.string(), base64: v.string(), filename: v.string(), channel: v.optional(v.string()), threadTs: v.optional(v.string()), comment: v.optional(v.string()) },
  handler: async (ctx, { mateId, secret, base64, filename, channel, threadTs, comment }): Promise<{ channel: string; fileId: string | null }> => {
    requireServerSecret(secret);
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const destination = channel ?? await ownerDm(ctx, mateId, secret);
    const ticket = await call(ctx, mateId, secret, "files.getUploadURLExternal", { filename, length: String(bytes.length) });
    if (typeof ticket.upload_url !== "string" || typeof ticket.file_id !== "string") throw new ConvexError("Slack did not give an upload URL");
    const put = await fetch(ticket.upload_url, { method: "POST", body: bytes, signal: AbortSignal.timeout(30_000) });
    if (!put.ok) throw new ConvexError(`Slack refused the upload (${put.status})`);
    await call(ctx, mateId, secret, "files.completeUploadExternal", {
      files: [{ id: ticket.file_id, title: filename }], channel_id: destination,
      ...(threadTs ? { thread_ts: threadTs } : {}), ...(comment ? { initial_comment: comment } : {}),
    });
    return { channel: destination, fileId: ticket.file_id };
  },
});

/** The latest messages of a channel or DM the app can see, newest last. */
export const readMessages = action({
  args: { mateId: v.id("mates"), secret: v.string(), channel: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { mateId, secret, channel, limit }) => {
    requireServerSecret(secret);
    const body = await call(ctx, mateId, secret, "conversations.history", { channel, limit: String(Math.min(Math.max(limit ?? 30, 1), 100)) });
    return trimmed(body.messages).reverse();
  },
});

export const readThread = action({
  args: { mateId: v.id("mates"), secret: v.string(), channel: v.string(), threadTs: v.string() },
  handler: async (ctx, { mateId, secret, channel, threadTs }) => {
    requireServerSecret(secret);
    const body = await call(ctx, mateId, secret, "conversations.replies", { channel, ts: threadTs, limit: "100" });
    return trimmed(body.messages);
  },
});

/** What the model needs to follow a conversation, and nothing it does not. */
function trimmed(messages: unknown): { user: string; text: string; ts: string }[] {
  if (!Array.isArray(messages)) return [];
  return messages.map((m: { user?: unknown; bot_id?: unknown; text?: unknown; ts?: unknown }) => ({
    user: typeof m.user === "string" ? m.user : typeof m.bot_id === "string" ? m.bot_id : "unknown",
    text: typeof m.text === "string" ? m.text : "",
    ts: typeof m.ts === "string" ? m.ts : "",
  }));
}

/** Any still-active owner's sign-in in a workspace: the bot is the workspace's, whoever installed it. */
export const installationForAgent = internalQuery({
  args: { teamId: v.string() },
  handler: async (ctx, { teamId }) => {
    const rows = await ctx.db
      .query("matePluginConnections")
      .withIndex("by_account", (q) => q.eq("pluginId", PLUGIN).eq("account.teamId", teamId))
      .collect();
    for (const row of rows) if (await isActiveMember(ctx, row.organizationId, row.ownerId)) return row;
    return null;
  },
});

/**
 * One line to a Slack user the app cannot serve ("not connected", "sign
 * in again"), posted with the workspace's bot token as it stands: a
 * courtesy, best effort, so no refresh and no mate behind it.
 */
export const sayForAgent = action({
  args: { secret: v.string(), teamId: v.string(), channel: v.string(), text: v.string(), threadTs: v.optional(v.string()) },
  handler: async (ctx, { secret, teamId, channel, text, threadTs }) => {
    requireServerSecret(secret);
    const row: Doc<"matePluginConnections"> | null = await ctx.runQuery(internal.mates.slack.installationForAgent, { teamId });
    if (!row) return false;
    await slackApi("chat.postMessage", await decryptSecret(row.encryptedAccessToken), { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
    return true;
  },
});
