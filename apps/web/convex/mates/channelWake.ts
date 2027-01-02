import { v } from "convex/values";
import { type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { enqueueWake } from "./wakeOutbox";
import { LIMITS, parsePrincipal, type PrincipalId } from "../lib/mateChannels";
import type { Appended, Principal } from "../lib/mateRooms";
import { audienceFor, type AudienceMember } from "../lib/matePolicy";
import { walletStanding } from "../billing/credits";
import { isActiveMember } from "./index";
import { recordDenied } from "./channels";
import { isLocked } from "./locked";

/**
 * The trusted context of a channel conversation, merged into the mate's
 * seed as `channel`. Absent for a wake into the 1:1 conversation.
 */
export const wakeChannel = v.object({
  channelId: v.id("mateChannels"),
  requesterId: v.string(),
  audience: v.union(v.literal("owner"), v.literal("org_member")),
  chargeTo: v.string(),
  originConversationId: v.optional(v.string()),
  budgetEventId: v.optional(v.string()),
  hop: v.number(),
});

export type WakeArgs = {
  mateId: Id<"mates">;
  /** `ch:<channelId>:ag:<mateId>` for a channel, the mate id for its 1:1. */
  conversationId: string;
  signal: { type: string; body: string; attributes: Record<string, string>; idempotencyKey: string };
  channel?: {
    channelId: Id<"mateChannels">;
    requesterId: string;
    audience: "owner" | "org_member";
    chargeTo: string;
    originConversationId?: string;
    budgetEventId?: string;
    hop: number;
  };
};

/** The conversation id of a mate in a channel. */
export function channelConversationId(channelId: Id<"mateChannels">, mateId: Id<"mates">): string {
  return `ch:${channelId}:ag:${mateId}`;
}

/**
 * Wake a mate once this mutation commits: a row in the outbox
 * (wakeOutbox.ts), sent with retries. A channel wake's trusted fields also
 * go on the signal's attributes, where the channel conversation reads them
 * on every turn (Flue keeps initialData from the first wake only), so no
 * caller can send a wake the mate's tools would refuse.
 */
export async function scheduleWake(ctx: MutationCtx, wake: WakeArgs): Promise<void> {
  const { channel } = wake;
  const attributes = channel
    ? {
        ...wake.signal.attributes,
        channelId: channel.channelId,
        requesterId: channel.requesterId,
        audience: channel.audience,
        hop: String(channel.hop),
        ...(channel.budgetEventId ? { budgetEventId: channel.budgetEventId } : {}),
      }
    : wake.signal.attributes;
  await enqueueWake(ctx, { mateId: wake.mateId, conversationId: wake.conversationId, signal: { ...wake.signal, attributes }, channel });
}

// --- Who a message wakes (the dispatch guard) ---

const HOUR_MS = 60 * 60 * 1000;

/** Why an addressed mate was not woken; each is a dispatch.denied event. */
export type WakeRefusal = "unreachable" | "turn_budget" | "hourly_cap" | "mention_hops" | "credits";

export type WakeOutcome =
  | { targetId: PrincipalId; woken: true; hop: number; repeat?: true }
  | { targetId: PrincipalId; woken: false; reason: WakeRefusal };

/** What woke the addressed mates: a message, or a channel being opened with them. */
export interface WakeCause {
  channel: Doc<"mateChannels">;
  sender: Principal;
  /** A message's event id, or `open:<channelId>`: with the target, the wake's idempotency key. */
  causeId: string;
  addressed: PrincipalId[];
  /** The hop of the message's own mention chain: 0 for a human's message and for an opening. */
  hop: number;
  /**
   * Whether waking a mate not yet woken on this budget is one more step of
   * an agent-to-agent mention chain: an agent's message outside a direct
   * channel. A human's message, an opening, and a direct channel (whose
   * mates are all addressed by its type) never are.
   */
  chain: boolean;
  budgetEventId?: string;
  /** The signal's type and body, and attributes the cause adds (who said it, the seq). */
  signal: { type: string; body: string; attributes: Record<string, string> };
}

/** The user behind a principal: themselves, or an agent's owner. */
async function ownerOfPrincipal(ctx: MutationCtx, principal: Principal): Promise<Id<"users"> | null> {
  const parsed = parsePrincipal(principal.id);
  if (!parsed || parsed.kind !== principal.kind) return null;
  if (parsed.kind === "user") return ctx.db.normalizeId("users", parsed.userId);
  const mateId = ctx.db.normalizeId("mates", parsed.mateId);
  return mateId ? ((await ctx.db.get(mateId))?.ownerId ?? null) : null;
}

/** The members as the audience rule reads them, now: membership changes after a channel opens. */
async function audienceMembers(ctx: MutationCtx, channelId: Id<"mateChannels">): Promise<AudienceMember[]> {
  const rows = await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_channel", (q) => q.eq("channelId", channelId))
    .take(500);
  const audience: AudienceMember[] = [];
  for (const row of rows) {
    if (row.kind === "user" && row.userId) audience.push({ kind: "user", userId: row.userId });
    else if (row.kind === "agent" && row.mateId) {
      const mate = await ctx.db.get(row.mateId);
      if (mate) audience.push({ kind: "agent", ownerId: mate.ownerId });
    }
  }
  return audience;
}

/**
 * Who pays for a turn: the person behind its budget. A person's
 * message is its own budget, so they pay; a channel opened from a 1:1 turn
 * (`turn:<mateId>:<submissionId>`) is paid by that mate's owner; an owner's
 * approval decision is their own event. With no budget (an agent-only
 * channel), the channel's chargeTo.
 */
async function payerFor(ctx: MutationCtx, channel: Doc<"mateChannels">, budgetEventId: string | undefined): Promise<PrincipalId> {
  if (!budgetEventId) return channel.chargeTo;
  const turn = /^turn:([^:]+):/.exec(budgetEventId);
  if (turn) {
    const mateId = ctx.db.normalizeId("mates", turn[1]);
    const mate = mateId ? await ctx.db.get(mateId) : null;
    return mate && mate.organizationId === channel.organizationId
      ? `casuro:${channel.organizationId}:user:${mate.ownerId}`
      : channel.chargeTo;
  }
  const eventId = ctx.db.normalizeId("mateChannelEvents", budgetEventId);
  const event = eventId ? await ctx.db.get(eventId) : null;
  return event && event.senderKind === "user" && event.organizationId === channel.organizationId ? event.senderId : channel.chargeTo;
}

/** Whether a payer may take on another turn: the credit check every mate turn makes. */
async function chargeable(ctx: MutationCtx, channel: Doc<"mateChannels">, payer: PrincipalId): Promise<boolean> {
  const parsed = parsePrincipal(payer);
  const userId = parsed?.kind === "user" ? ctx.db.normalizeId("users", parsed.userId) : null;
  const org = await ctx.db.get(channel.organizationId);
  if (!userId || !org) return false;
  return (await walletStanding(ctx, org, userId)).canSpend;
}

/**
 * Wakes the mates a message (or an opening) addresses: the room service is
 * the only waker. For each, in order:
 *
 * 1. never the sender;
 * 2. the dispatch guard: the target is a mate in this channel now, and its
 *    owner and the sender's are active members. Reach was checked when
 *    it entered, at open or invite; lowering its discoverability later does
 *    not take it out of channels it is in;
 * 3. the turn budget: LIMITS.AGENT_TURNS_PER_HUMAN_MESSAGE wakes per
 *    budget, which is a human message's id, or for a channel opened from a
 *    1:1 conversation that turn's (`turn:<mateId>:<submissionId>`, chosen
 *    by Flue, so every channel one owner message opens shares it); with no
 *    budget, LIMITS.AGENT_ONLY_TURNS_PER_CHANNEL_PER_HOUR wakes in the
 *    channel in the last hour;
 * 4. the mention hop cap: a wake that extends an agent mention chain to a
 *    mate not yet woken on this budget is one hop further, and none goes
 *    past LIMITS.MENTION_HOPS;
 * 5. the turn's payer (payerFor) can spend (chargeable).
 *
 * A refusal is a dispatch.denied event and no wake. A wake is a row in
 * mateChannelWakes (what 3 and 4 count) and a scheduled delivery with the
 * trusted context, the audience computed now from the current members.
 * Once per (cause, mate): a repeat is a no-op.
 */
export async function wakeAddressed(ctx: MutationCtx, cause: WakeCause): Promise<WakeOutcome[]> {
  const { channel, sender, budgetEventId } = cause;
  const senderOwnerId = await ownerOfPrincipal(ctx, sender);
  const targets = [...new Set(cause.addressed)].filter((id) => id !== sender.id);
  if (targets.length === 0) return [];
  const audience = await audienceMembers(ctx, channel._id);
  const now = Date.now();
  const outcomes: WakeOutcome[] = [];
  const payer = await payerFor(ctx, channel, budgetEventId);
  let payable: boolean | null = null;

  const deny = async (targetId: PrincipalId, reason: WakeRefusal) => {
    await recordDenied(ctx, channel.organizationId, sender, "dispatch.denied", {
      targetId,
      reason,
      hop: cause.hop,
      ...(budgetEventId ? { budgetEventId } : {}),
    });
    outcomes.push({ targetId, woken: false, reason });
  };

  for (const targetId of targets) {
    const parsed = parsePrincipal(targetId);
    const mateId = parsed?.kind === "agent" ? ctx.db.normalizeId("mates", parsed.mateId) : null;
    const member = mateId
      ? await ctx.db
          .query("mateChannelMembers")
          .withIndex("by_channel_principal", (q) => q.eq("channelId", channel._id).eq("principalId", targetId))
          .first()
      : null;
    const candidate = member && mateId ? await ctx.db.get(mateId) : null;
    const mate =
      candidate &&
      !isLocked(candidate) &&
      senderOwnerId &&
      candidate.organizationId === channel.organizationId &&
      (await isActiveMember(ctx, channel.organizationId, senderOwnerId)) &&
      (await isActiveMember(ctx, channel.organizationId, candidate.ownerId))
        ? candidate
        : null;
    if (!mate) {
      await deny(targetId, "unreachable");
      continue;
    }

    const idempotencyKey = `wake:${cause.causeId}:${mate._id}`;
    const earlier = await ctx.db
      .query("mateChannelWakes")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey))
      .first();
    if (earlier) {
      outcomes.push({ targetId, woken: true, hop: earlier.hop, repeat: true });
      continue;
    }

    if (budgetEventId) {
      const spent = await ctx.db
        .query("mateChannelWakes")
        .withIndex("by_budget", (q) => q.eq("budgetEventId", budgetEventId))
        .take(LIMITS.AGENT_TURNS_PER_HUMAN_MESSAGE);
      if (spent.length >= LIMITS.AGENT_TURNS_PER_HUMAN_MESSAGE) {
        await deny(targetId, "turn_budget");
        continue;
      }
    } else {
      const lastHour = await ctx.db
        .query("mateChannelWakes")
        .withIndex("by_channel_budget_time", (q) => q.eq("channelId", channel._id).eq("budgetEventId", undefined).gte("createdAt", now - HOUR_MS))
        .take(LIMITS.AGENT_ONLY_TURNS_PER_CHANNEL_PER_HOUR);
      if (lastHour.length >= LIMITS.AGENT_ONLY_TURNS_PER_CHANNEL_PER_HOUR) {
        await deny(targetId, "hourly_cap");
        continue;
      }
    }

    let hop = cause.hop;
    if (cause.chain) {
      const already = await ctx.db
        .query("mateChannelWakes")
        .withIndex("by_channel_mate_budget", (q) => {
          const same = q.eq("channelId", channel._id).eq("mateId", mate._id).eq("budgetEventId", budgetEventId);
          return budgetEventId ? same : same.gte("createdAt", now - HOUR_MS);
        })
        .first();
      if (!already) hop += 1;
      if (hop > LIMITS.MENTION_HOPS) {
        await deny(targetId, "mention_hops");
        continue;
      }
    }

    payable ??= await chargeable(ctx, channel, payer);
    if (!payable) {
      await deny(targetId, "credits");
      continue;
    }

    await ctx.db.insert("mateChannelWakes", {
      organizationId: channel.organizationId,
      channelId: channel._id,
      mateId: mate._id,
      causeId: cause.causeId,
      ...(budgetEventId ? { budgetEventId } : {}),
      hop,
      chargeTo: payer,
      idempotencyKey,
      createdAt: now,
    });
    const audienceNow = audienceFor(audience, mate.ownerId);
    await scheduleWake(ctx, {
      mateId: mate._id,
      conversationId: channelConversationId(channel._id, mate._id),
      signal: {
        type: cause.signal.type,
        body: cause.signal.body,
        attributes: {
          ...cause.signal.attributes,
          channelId: channel._id,
          requesterId: sender.id,
          audience: audienceNow,
          hop: String(hop),
          ...(budgetEventId ? { budgetEventId } : {}),
        },
        idempotencyKey,
      },
      channel: {
        channelId: channel._id,
        requesterId: sender.id,
        audience: audienceNow,
        chargeTo: payer,
        ...(channel.originConversationId ? { originConversationId: channel.originConversationId } : {}),
        ...(budgetEventId ? { budgetEventId } : {}),
        hop,
      },
    });
    outcomes.push({ targetId, woken: true, hop });
  }
  return outcomes;
}

/**
 * Wakes whom a message just appended addresses (appendMessage): the one
 * call after every post, a person's or a mate's. The message's text is the
 * signal's body; who wrote it rides in the attributes.
 */
export async function wakeForMessage(ctx: MutationCtx, appended: Appended, body: string, senderName: string): Promise<WakeOutcome[]> {
  const channel = await ctx.db.get(appended.channelId);
  if (!channel) return [];
  return await wakeAddressed(ctx, {
    channel,
    sender: appended.sender,
    causeId: appended.eventId,
    addressed: appended.addressed,
    hop: appended.hop,
    chain: !appended.human && channel.type !== "direct",
    ...(appended.budgetEventId ? { budgetEventId: appended.budgetEventId } : {}),
    signal: {
      type: "channel.message",
      body,
      attributes: { eventId: appended.eventId, seq: String(appended.seq), from: senderName, fromKind: appended.sender.kind },
    },
  });
}

/**
 * Wakes a mate's 1:1 conversation from one of its channels: its id is the
 * mate's, it carries no channel context, and the channel's budget goes on
 * in the attributes so a channel the 1:1 opens next draws on the same one.
 * The owner's own conversation, so the owner pays, and only when their
 * wallet can (the same check as a send). The channel is named in the
 * attributes, so the 1:1 can post back to it.
 */
export async function wakeOwner(
  ctx: MutationCtx,
  from: {
    mate: Doc<"mates">;
    channel: Doc<"mateChannels">;
    seq: number;
    budgetEventId?: string;
    signal: { type: "channel.report" | "channel.notify"; body: string; attributes?: Record<string, string>; idempotencyKey: string };
  },
): Promise<boolean> {
  const { mate, channel, signal } = from;
  const org = await ctx.db.get(mate.organizationId);
  if (!org) return false;
  if (!(await walletStanding(ctx, org, mate.ownerId)).canSpend) return false;
  await scheduleWake(ctx, {
    mateId: mate._id,
    conversationId: mate._id,
    signal: {
      type: signal.type,
      body: signal.body,
      attributes: {
        ...signal.attributes,
        channelId: channel._id,
        seq: String(from.seq),
        ...(channel.name ? { channelName: channel.name } : {}),
        ...(from.budgetEventId ? { budgetEventId: from.budgetEventId } : {}),
      },
      idempotencyKey: signal.idempotencyKey,
    },
  });
  return true;
}

/** Wakes the 1:1 with what the channel reported (report_back). */
export async function wakeOrigin(
  ctx: MutationCtx,
  report: { mate: Doc<"mates">; channel: Doc<"mateChannels">; eventId: Id<"mateChannelEvents">; seq: number; summary: string; budgetEventId?: string },
): Promise<boolean> {
  const { mate, channel, seq, budgetEventId } = report;
  return await wakeOwner(ctx, {
    mate,
    channel,
    seq,
    ...(budgetEventId ? { budgetEventId } : {}),
    signal: { type: "channel.report", body: report.summary, idempotencyKey: `report:${report.eventId}` },
  });
}
