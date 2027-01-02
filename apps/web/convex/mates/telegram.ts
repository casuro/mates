import { completeMission } from "../missions/award";
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { activeMember, isActiveMember } from "./index";
import { requireServerSecret } from "../lib/serverSecret";
import type { Doc, Id } from "../_generated/dataModel";
import { MODEL_CATALOG, hasCapabilities, isRouter } from "../lib/ai/catalog";
import { savedModel } from "../lib/ai/modelAccess";
import { walletStanding } from "../billing/credits";
import { PRODUCT_NAME } from "../lib/product";
import { isLocked } from "./locked";

// Telegram linking. A chat belongs to a person, not to one of their mates:
// they link once, and a row of buttons under the keyboard says which mate is
// listening. Switching is a tap, so nothing about having several assistants
// costs any setup.
//
// The handshake, in order:
//
//   1. The owner starts a link in Casuro (startLink) and gets a t.me deep
//      link carrying a one-shot code.
//   2. Telegram delivers "/start <code>" to the flue channel
//      (apps/agents/flue/src/channels/telegram.ts), which spends the code here
//      (linkForAgent) and binds the chat to that person.
//   3. Later messages resolve the chat to its owner and whichever mate is
//      active (resolveForAgent); tapping a name switches it (switchForAgent).
//
// The code is what keeps a stranger who finds the mate out of a machine
// holding someone's logins: the chat id is only ever written by step 2.

const CODE_TTL_MS = 15 * 60 * 1000;

/** Unambiguous in a link someone may retype: no O/0, I/l/1. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function newCode(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

async function clearLinkCodes(ctx: MutationCtx, organizationId: Id<"organizations">, ownerId: Id<"users">): Promise<void> {
  const codes = await ctx.db.query("mateTelegramCodes")
    .withIndex("by_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId))
    .collect();
  for (const code of codes) await ctx.db.delete(code._id);
}

export async function unlinkTelegramForOwner(ctx: MutationCtx, organizationId: Id<"organizations">, ownerId: Id<"users">): Promise<void> {
  const chats = await ctx.db.query("mateTelegramChats")
    .withIndex("by_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId))
    .collect();
  for (const chat of chats) await ctx.db.delete(chat._id);
  await clearLinkCodes(ctx, organizationId, ownerId);
  const plugin = await ctx.db.query("matePlugins")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId).eq("pluginId", "telegram"))
    .first();
  if (plugin) await ctx.db.delete(plugin._id);
}

/** The owner's mates, most recently used first: the order of the buttons. */
async function matesOf(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  ownerId: Id<"users">,
): Promise<Doc<"mates">[]> {
  const mates = await ctx.db
    .query("mates")
    .withIndex("by_org_owner", (q) =>
      q.eq("organizationId", organizationId).eq("ownerId", ownerId),
    )
    .collect();
  return mates.filter((mate) => !isLocked(mate)).sort(
    (a, b) => (b.lastMessageAt ?? b._creationTime) - (a.lastMessageAt ?? a._creationTime),
  );
}

/**
 * Whether a mate's model can look at a picture. The registry synced from
 * OpenRouter says what a model takes (convex/ai/models.ts); the catalog's
 * hand-written flags are the fallback for a model the sync has not seen.
 * The router always can: it only ever picks a candidate that covers the
 * turn in front of it.
 */
async function canSee(ctx: QueryCtx | MutationCtx, mate: Doc<"mates">): Promise<boolean> {
  const id = savedModel(mate.model);
  if (isRouter(id)) return true;
  const row = await ctx.db
    .query("aiModels")
    .withIndex("by_model", (q) => q.eq("modelId", id))
    .first();
  if (row) return row.inputModalities.includes("image");
  const model = MODEL_CATALOG.find((m) => m.id === id);
  return model ? hasCapabilities(model, ["vision"]) : false;
}

/** The shape the channel needs to answer and to draw the buttons. */
async function chatView(ctx: QueryCtx | MutationCtx, chat: Doc<"mateTelegramChats">) {
  const mates = await matesOf(ctx, chat.organizationId, chat.ownerId);
  const active =
    mates.find((b) => b._id === chat.activeMateId) ?? mates[0] ?? null;
  return {
    mateId: active?._id ?? null,
    mateName: active?.name ?? null,
    // So the channel can say "this mate cannot see photos" before a
    // text-only model apologises vaguely for the same thing.
    canSee: active ? await canSee(ctx, active) : false,
    mates: await Promise.all(mates.map(async (b) => ({ mateId: b._id, name: b.name, canSee: await canSee(ctx, b) }))),
  };
}

/** The @name of the Telegram mate Casuro talks through, if one is set. */
export const config = query({
  args: {},
  handler: async () => {
    const username = process.env.TELEGRAM_BOT_USERNAME ?? "";
    return { username, configured: username.length > 0 };
  },
});

/** Whether this person's Telegram is linked, for the plugin browser. */
export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return { linked: false as const };
    const chat = await ctx.db
      .query("mateTelegramChats")
      .withIndex("by_owner", (q) =>
        q.eq("organizationId", organizationId).eq("ownerId", user._id),
      )
      .first();
    if (!chat) return { linked: false as const };
    const active = chat.activeMateId ? await ctx.db.get(chat.activeMateId) : null;
    return {
      linked: true as const,
      linkedAt: chat.linkedAt,
      activeMateName: active?.name ?? null,
    };
  },
});

export const startLink = mutation({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");

    const username = process.env.TELEGRAM_BOT_USERNAME;
    if (!username) {
      throw new ConvexError(
        `Telegram is not switched on for ${PRODUCT_NAME} yet: set TELEGRAM_BOT_USERNAME on the Convex deployment.`,
      );
    }

    await clearLinkCodes(ctx, organizationId, user._id);
    const code = newCode();
    const expiresAt = Date.now() + CODE_TTL_MS;
    await ctx.db.insert("mateTelegramCodes", {
      organizationId,
      ownerId: user._id,
      code,
      expiresAt,
    });

    return { code, url: `https://t.me/${username}?start=${code}`, expiresAt };
  },
});

export const unlink = mutation({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");
    await unlinkTelegramForOwner(ctx, organizationId, user._id);
  },
});

// --- Called by the flue channel, never by a browser ---

export const linkForAgent = mutation({
  args: { secret: v.string(), code: v.string(), chatId: v.number() },
  handler: async (ctx, { secret, code, chatId }) => {
    requireServerSecret(secret);

    const row = await ctx.db
      .query("mateTelegramCodes")
      .withIndex("by_code", (q) => q.eq("code", code.trim().toUpperCase()))
      .first();
    if (!row) return { ok: false as const, reason: "unknown" as const };
    if (row.usedAt) return { ok: false as const, reason: "used" as const };
    if (row.expiresAt < Date.now()) return { ok: false as const, reason: "expired" as const };
    if (!(await isActiveMember(ctx, row.organizationId, row.ownerId))) return { ok: false as const, reason: "expired" as const };

    // One chat, one person. Whatever else claimed this chat loses it, and a
    // person's older chat is replaced rather than duplicated.
    const claimed = await ctx.db
      .query("mateTelegramChats")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .collect();
    for (const other of claimed) await ctx.db.delete(other._id);
    const mine = await ctx.db
      .query("mateTelegramChats")
      .withIndex("by_owner", (q) =>
        q.eq("organizationId", row.organizationId).eq("ownerId", row.ownerId),
      )
      .collect();
    for (const other of mine) await ctx.db.delete(other._id);

    const mates = await matesOf(ctx, row.organizationId, row.ownerId);
    const chatRowId = await ctx.db.insert("mateTelegramChats", {
      organizationId: row.organizationId,
      ownerId: row.ownerId,
      chatId,
      activeMateId: mates[0]?._id,
      linkedAt: Date.now(),
    });
    await ctx.db.patch(row._id, { usedAt: Date.now() });
    // Reaching a mate from outside Casuro is a mission (convex/missions).
    await completeMission(ctx, { userId: row.ownerId, organizationId: row.organizationId, mission: "channel" });

    // Keep the plugin row honest: linking is what "added" means here.
    const plugin = await ctx.db
      .query("matePlugins")
      .withIndex("by_owner_plugin", (q) =>
        q
          .eq("organizationId", row.organizationId)
          .eq("ownerId", row.ownerId)
          .eq("pluginId", "telegram"),
      )
      .first();
    if (plugin) await ctx.db.patch(plugin._id, { status: "added", lastError: undefined });
    else {
      await ctx.db.insert("matePlugins", {
        organizationId: row.organizationId,
        ownerId: row.ownerId,
        pluginId: "telegram",
        status: "added",
        addedAt: Date.now(),
      });
    }

    const chat = await ctx.db.get(chatRowId);
    return { ok: true as const, ...(await chatView(ctx, chat!)) };
  },
});

export const resolveForAgent = query({
  args: { secret: v.string(), chatId: v.number() },
  handler: async (ctx, { secret, chatId }) => {
    requireServerSecret(secret);
    const chat = await ctx.db
      .query("mateTelegramChats")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .first();
    if (!chat || !(await isActiveMember(ctx, chat.organizationId, chat.ownerId))) return null;
    const view = await chatView(ctx, chat);
    // A message here is a metered turn, held to the rule a send from the
    // web chat is (mates/index.ts sendTargetFor): said, not thrown, so the
    // channel can tell the chat why.
    const org = await ctx.db.get(chat.organizationId);
    const standing = org ? await walletStanding(ctx, org, chat.ownerId) : null;
    if (!standing || standing.canSpend) return view;
    return { ...view, blocked: standing.blockedReason ?? "Out of credits" };
  },
});

/** A tapped button: make that mate the one listening in this chat. */
export const switchForAgent = mutation({
  args: { secret: v.string(), chatId: v.number(), name: v.string() },
  handler: async (ctx, { secret, chatId, name }) => {
    requireServerSecret(secret);
    const chat = await ctx.db
      .query("mateTelegramChats")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .first();
    if (!chat || !(await isActiveMember(ctx, chat.organizationId, chat.ownerId))) return null;

    const wanted = name.trim().toLowerCase();
    const mates = await matesOf(ctx, chat.organizationId, chat.ownerId);
    const mate = mates.find((b) => b.name.trim().toLowerCase() === wanted);
    if (!mate) return null;

    await ctx.db.patch(chat._id, { activeMateId: mate._id });
    return { mateId: mate._id, mateName: mate.name, mates: mates.map((b) => ({ mateId: b._id, name: b.name })) };
  },
});

/** The chat a mate's owner has linked, if any: how a mate reaches them. */
export async function telegramChatFor(
  ctx: QueryCtx | MutationCtx,
  mate: Doc<"mates">,
): Promise<{ chatId: number } | null> {
  if (isLocked(mate)) return null;
  const chat = await ctx.db
    .query("mateTelegramChats")
    .withIndex("by_owner", (q) =>
      q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId),
    )
    .first();
  return chat && await isActiveMember(ctx, chat.organizationId, chat.ownerId) ? { chatId: chat.chatId } : null;
}
