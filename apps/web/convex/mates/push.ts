import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  type MutationCtx,
} from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { authenticatedUser } from "../lib/auth";
import { requireServerSecret } from "../lib/serverSecret";
import { mascotCharacter, shapeOf } from "../lib/agentLooks";
import { avatarOf } from "../lib/mateAvatar";

// Push notifications to the owner's iPhone. Three things are worth one: a mate finished a 1:1 turn (a reply,
// a routine's result), a turn failed, and a mate is waiting on an approval.
// A reply is not pushed while its chat is in view somewhere; an approval
// always is. The phone registers its Expo push token once the owner allows
// notifications; sending is one request to Expo's push service, whose
// answers say which tokens are dead.

/**
 * How fresh `mates.ownerInViewAt` must be for the chat to count as in view:
 * the heartbeat comes every two minutes (PRESENCE_EVERY_MS on both the web
 * page and the phone), and leaving clears the field, so this only has to
 * outlast one heartbeat.
 */
export const IN_VIEW_MS = 150_000;

/** As much of a reply as a notification shows. */
const PREVIEW_MAX = 140;
/** What a reply with no words to show says. */
const REPLIED = "Sent you a reply.";

const EXPO_SEND = "https://exp.host/--/api/v2/push/send";
const EXPO_RECEIPTS = "https://exp.host/--/api/v2/push/getReceipts";
/** Expo has a receipt ready within this long of accepting a notification. */
const RECEIPTS_AFTER_MS = 15 * 60_000;

const isExpoToken = (token: string) => /^Expo(nent)?PushToken\[[^\]]+\]$/.test(token);

/** This phone may be notified, for the signed-in person. A token moves with whoever signs in on the phone. */
export const register = mutation({
  args: { token: v.string(), build: v.optional(v.string()) },
  handler: async (ctx, { token, build }) => {
    const user = await authenticatedUser(ctx);
    if (!isExpoToken(token)) return null;
    const existing = await ctx.db
      .query("pushDevices")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    const row = { userId: user._id, token, platform: "ios" as const, build, lastSeenAt: Date.now() };
    if (existing) await ctx.db.patch(existing._id, row);
    else await ctx.db.insert("pushDevices", row);
    return null;
  },
});

/** At sign-out: this phone stops being notified for the person leaving it. */
export const unregister = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const user = await authenticatedUser(ctx);
    const existing = await ctx.db
      .query("pushDevices")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    if (existing?.userId === user._id) await ctx.db.delete(existing._id);
    return null;
  },
});

/** One line of a mate's words for a notification: Markdown marks off, whitespace folded, cut at a word. */
export function preview(text: string): string {
  const line = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (line.length <= PREVIEW_MAX) return line;
  const cut = line.slice(0, PREVIEW_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), PREVIEW_MAX - 20)).trimEnd()}…`;
}

/**
 * A picture of the mate for its notifications: its own avatar, or its
 * character's portrait as the web app serves it. The phone's notification
 * extension puts it where the app's icon
 * would be. Without one, and when the phone cannot fetch it, the app's icon
 * stays.
 */
export async function mateImage(ctx: MutationCtx, mate: Doc<"mates">): Promise<string | undefined> {
  const avatar = await avatarOf(ctx, mate);
  if (avatar) return avatar.standing;
  const character = mascotCharacter(shapeOf(mate));
  const base = process.env.NEXT_PUBLIC_BASE_APP_URL?.replace(/\/+$/, "");
  return character && base ? `${base}/images/mascot-clips/${character}/portrait-neutral.png` : undefined;
}

/** What a notification opens when tapped: the account, then the chat or the channel in it. */
type Opens = { accountId: Id<"organizations">; mateId?: Id<"mates">; channelId?: Id<"mateChannels"> };

/**
 * Whether a server keeps its mates' words to itself (PRIVATE_NOTIFICATIONS,
 * SELF_HOSTING.md): a notification passes through Expo and Apple on its way.
 */
const wordsStayHere = () => /^(1|true|yes|on)$/i.test(process.env.PRIVATE_NOTIFICATIONS?.trim() ?? "");

/**
 * Notify a person's phones; nothing is scheduled for someone with none.
 * `plain` is sent in place of `body` when the words stay here, and then no
 * picture's address either: what is left is the mate's name and what to open.
 */
export async function pushToUser(
  ctx: MutationCtx,
  userId: Id<"users">,
  { plain, body, from, ...rest }: { title: string; body: string; plain: string; opens: Opens; from?: { sender: string; image?: string } },
): Promise<void> {
  const device = await ctx.db
    .query("pushDevices")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  if (!device) return;
  const quiet = wordsStayHere();
  await ctx.scheduler.runAfter(0, internal.mates.push.deliver, {
    userId,
    ...rest,
    body: quiet ? plain : body,
    from: quiet && from ? { sender: from.sender } : from,
  });
}

/** Whether a reply from this mate needs no push: its chat is in view on a page or the phone. */
export function inView(mate: Doc<"mates">, now: number): boolean {
  return (mate.ownerInViewAt ?? 0) > now - IN_VIEW_MS;
}

/**
 * A 1:1 turn of a mate ended (apps/agents/flue/src/channels/push.ts): it
 * replied, or it failed. Convex decides whether the owner hears about it.
 */
export const turnForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.string(),
    outcome: v.union(v.literal("replied"), v.literal("failed")),
    text: v.string(),
  },
  handler: async (ctx, { secret, mateId, outcome, text }) => {
    requireServerSecret(secret);
    const id = ctx.db.normalizeId("mates", mateId);
    const mate = id ? await ctx.db.get(id) : null;
    if (!mate || inView(mate, Date.now())) return null;
    const words = preview(text);
    await pushToUser(ctx, mate.ownerId, {
      title: mate.name,
      body: outcome === "failed" ? `Couldn't finish${words ? `: ${words}` : "."}` : words || REPLIED,
      plain: outcome === "failed" ? "Couldn't finish." : REPLIED,
      opens: { accountId: mate.organizationId, mateId: mate._id },
      from: { sender: mate._id, image: await mateImage(ctx, mate) },
    });
    return null;
  },
});

export const tokensFor = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) =>
    (
      await ctx.db
        .query("pushDevices")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect()
    ).map((device) => device.token),
});

/** The push service said these tokens are dead: the app was removed, or notifications revoked. */
export const drop = internalMutation({
  args: { tokens: v.array(v.string()) },
  handler: async (ctx, { tokens }) => {
    for (const token of tokens) {
      const device = await ctx.db
        .query("pushDevices")
        .withIndex("by_token", (q) => q.eq("token", token))
        .first();
      if (device) await ctx.db.delete(device._id);
    }
    return null;
  },
});

type Ticket = { status: "ok"; id: string } | { status: "error"; message?: string; details?: { error?: string } };

export const deliver = internalAction({
  args: {
    userId: v.id("users"),
    title: v.string(),
    body: v.string(),
    opens: v.object({
      accountId: v.id("organizations"),
      mateId: v.optional(v.id("mates")),
      channelId: v.optional(v.id("mateChannels")),
    }),
    // The mate it is from, and its picture.
    from: v.optional(v.object({ sender: v.string(), image: v.optional(v.string()) })),
  },
  handler: async (ctx, { userId, title, body, opens, from }) => {
    const tokens: string[] = await ctx.runQuery(internal.mates.push.tokensFor, { userId });
    if (tokens.length === 0) return null;
    const response = await fetch(EXPO_SEND, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      // mutableContent lets the phone's extension run on it, to add the face.
      body: JSON.stringify(
        tokens.map((to) => ({ to, title, body, sound: "default", data: { ...opens, ...from }, mutableContent: Boolean(from?.image) })),
      ),
    });
    if (!response.ok) throw new Error(`Expo push send failed: HTTP ${response.status}`);
    const tickets = ((await response.json()) as { data?: Ticket[] }).data ?? [];
    const dead: string[] = [];
    const sent: { id: string; token: string }[] = [];
    tickets.forEach((ticket, i) => {
      if (ticket.status === "ok") sent.push({ id: ticket.id, token: tokens[i] });
      else if (ticket.details?.error === "DeviceNotRegistered") dead.push(tokens[i]);
      // eslint-disable-next-line no-console -- a refused notification is otherwise silent; this is where it shows
      else console.warn("[push] not accepted:", ticket.details?.error ?? ticket.message ?? "unknown");
    });
    if (dead.length) await ctx.runMutation(internal.mates.push.drop, { tokens: dead });
    if (sent.length) await ctx.scheduler.runAfter(RECEIPTS_AFTER_MS, internal.mates.push.checkReceipts, { sent });
    return null;
  },
});

/** What Apple made of each notification Expo accepted: only a dead token needs anything done. */
export const checkReceipts = internalAction({
  args: { sent: v.array(v.object({ id: v.string(), token: v.string() })) },
  handler: async (ctx, { sent }) => {
    const response = await fetch(EXPO_RECEIPTS, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ ids: sent.map(({ id }) => id) }),
    });
    if (!response.ok) return null;
    const receipts = ((await response.json()) as { data?: Record<string, Ticket> }).data ?? {};
    const dead = sent
      .filter(({ id }) => {
        const receipt = receipts[id];
        return receipt?.status === "error" && receipt.details?.error === "DeviceNotRegistered";
      })
      .map(({ token }) => token);
    if (dead.length) await ctx.runMutation(internal.mates.push.drop, { tokens: dead });
    return null;
  },
});
