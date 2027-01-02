import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { aiComplete } from "../lib/ai/client";
import { POWER, dataScopes, agentPrincipal, parsePrincipal, userPrincipal, type Audience, type Level, type PrincipalId, type Scope } from "../lib/mateChannels";
import { READ_MAX, cleanText, type ChannelEvent, type Principal } from "../lib/mateRooms";
import {
  fieldLabel,
  HELD,
  HELD_UNCHECKED,
  checkMessages,
  holdScope,
  levelsKey,
  needsCheck,
  readVerdict,
  type FieldKind,
  type LevelsInForce,
  type Verdict,
} from "../lib/mateOutputCheck";
import { appendEvent, appendMessage, createChannel, memberRow, memberRows, ownerAnswered, readEvents } from "./channels";
import { channelAudience } from "./channelAudience";
import { grantedLevel, memberMate, requireRequester } from "./approvals";
import { levelValidator, scopeValidator } from "../lib/matePolicy";
import { levelForMate } from "./policy";
import { wakeAddressed, wakeOrigin, wakeOwner, type WakeOutcome } from "./channelWake";
import { askFromOneToOne, routeAppended } from "./requests";
import { PRODUCT_NAME } from "../lib/product";
import { requireAllowed } from "./locked";

// A mate's side of a channel, for Flue (the tool
// contracts): the server-secret functions behind post_to_channel,
// read_channel, open_channel and report_back (apps/agents/flue
// src/mate-channel.ts). The mate is named by its id with the secret; who
// it is (its org, its owner, its principal) is read from its row, never
// from the request. Every post and every opening wakes whom it addresses
// through channelWake.ts, the only waker. A post where others read passes
// the output check first (step 7, lib/mateOutputCheck.ts).

type Ctx = QueryCtx | MutationCtx;

/** The longest report back a mate may send its owner's conversation. */
const REPORT_MAX = 4000;
/** The longest word a mate carries to its owner from a channel (tell_owner). */
const NOTIFY_MAX = 2000;
/** How long a word to the owner stays open with no answer before the mate may send another. */
const NOTIFY_OPEN_MS = 60 * 60 * 1000;
/** What read_channel returns by default: the latest few, enough to catch up. */
const READ_FOR_AGENT_DEFAULT = 30;

async function callingMate(ctx: Ctx, mateId: Id<"mates">): Promise<{ mate: Doc<"mates">; principal: Principal }> {
  const mate = await ctx.db.get(mateId);
  if (!mate) throw new ConvexError("Mate not found");
  requireAllowed(mate);
  return { mate, principal: { id: agentPrincipal(mate.organizationId, mate._id), kind: "agent" } };
}

/** The channel when it is in the mate's org; anything else is not found, whether or not it exists. */
async function channelFor(ctx: Ctx, mate: Doc<"mates">, channelId: Id<"mateChannels">): Promise<Doc<"mateChannels">> {
  const channel = await ctx.db.get(channelId);
  if (!channel || channel.organizationId !== mate.organizationId) throw new ConvexError("Channel not found");
  return channel;
}

/** A principal's name as a channel shows it: a person's name or email, a mate's name. */
async function principalName(ctx: Ctx, id: PrincipalId): Promise<string> {
  const parsed = parsePrincipal(id);
  if (!parsed) return "";
  if (parsed.kind === "agent") {
    const mateId = ctx.db.normalizeId("mates", parsed.mateId);
    return (mateId && (await ctx.db.get(mateId))?.name) || "";
  }
  const userId = ctx.db.normalizeId("users", parsed.userId);
  const user = userId ? await ctx.db.get(userId) : null;
  return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "";
}

const MEMBER_DETAIL: Record<string, (target: string) => string> = {
  create: (t) => `added ${t}`,
  join: () => "joined",
  invite: (t) => `invited ${t}`,
  observe: (t) => `added ${t} to watch`,
  leave: () => "left",
  remove: (t) => `removed ${t}`,
};

/** One line for an event that is not a message: what happened, never a payload. */
async function eventDetail(ctx: Ctx, event: ChannelEvent): Promise<string> {
  const attrs = event.attrs ?? {};
  const target = attrs.targetId ? (await principalName(ctx, attrs.targetId)) || "someone" : "someone";
  switch (event.type) {
    case "channel.member": {
      const reason = attrs.reason ?? "";
      if (reason.startsWith("power:")) return "can post now";
      return (MEMBER_DETAIL[reason] ?? (() => "changed membership"))(target);
    }
    case "channel.invite":
      return `invited ${target}`;
    case "channel.share":
      if (attrs.reason === HELD || attrs.reason === HELD_UNCHECKED) return event.body ?? "held back a message";
      return `shared ${attrs.scope ?? "data"} at level ${attrs.level ?? "unknown"}`;
    case "channel.approval":
      return `recorded an approval (${[attrs.scope, attrs.level, attrs.reason].filter(Boolean).join(", ") || "updated"})`;
    case "channel.policy":
      return "changed a sharing setting";
    case "channel.request":
      return `request: ${event.body ?? attrs.state ?? "updated"}`;
    default:
      return event.type;
  }
}

/** The output check's bound: a post waits on it, so it is short. */
const CHECK_TIMEOUT_MS = 8_000;
/** Enough for the check's yes or no and a few kinds. */
const CHECK_MAX_TOKENS = 120;
/** Levels that move between the check and the post are checked again, this often. */
const POST_ATTEMPTS = 2;

const postArgs = {
  mateId: v.id("mates"),
  channelId: v.id("mateChannels"),
  text: v.string(),
  hop: v.number(),
  budgetEventId: v.optional(v.string()),
  idempotencyKey: v.optional(v.string()),
  /** Who the wake in front of the mate says asked: a grant they hold lifts a level. */
  requesterId: v.optional(v.string()),
  /** The request the mate's turn answers: a mate it mentions is asked as part of it. */
  requestId: v.optional(v.string()),
};

/** The scopes that can hold the owner's data now: the plugins they signed in to, in catalog order. */
export async function connectedScopes(ctx: Ctx, mate: Doc<"mates">): Promise<Scope[]> {
  const added = await ctx.db
    .query("matePlugins")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId))
    .collect();
  const connected = new Set(added.filter((p) => p.status === "added").map((p) => p.pluginId));
  return dataScopes().filter((scope) => connected.has(scope));
}

/**
 * The level in force for every scope, for this mate and the channel's
 * readers now: the policy for the audience, lifted by a grant the wake's
 * requester holds in this channel, as use_ability decides it.
 */
async function levelsInForce(
  ctx: Ctx,
  mate: Doc<"mates">,
  channelId: Id<"mateChannels">,
  requesterId: string | undefined,
): Promise<LevelsInForce> {
  const audience = await channelAudience(ctx, channelId, mate.ownerId);
  const levels = {} as Record<Scope, Level>;
  for (const scope of await connectedScopes(ctx, mate)) {
    levels[scope] = requesterId
      ? await grantedLevel(ctx, mate, { channelId, requesterId, scope, audience })
      : await levelForMate(ctx, mate, scope, audience);
  }
  return levels;
}

/**
 * Who pays for this turn, as the ledger books the turn itself
 * (ai/flueCosts.ts resolveOwner): the payer of the mate's latest wake in
 * the channel, else the channel's chargeTo. Undefined when that is no person.
 */
async function turnPayer(ctx: Ctx, channel: Doc<"mateChannels">, mateId: Id<"mates">): Promise<Id<"users"> | undefined> {
  const wake = await ctx.db
    .query("mateChannelWakes")
    .withIndex("by_channel_mate_time", (q) => q.eq("channelId", channel._id).eq("mateId", mateId))
    .order("desc")
    .first();
  const payer = parsePrincipal(wake?.chargeTo ?? channel.chargeTo);
  return payer?.kind === "user" && payer.organizationId === channel.organizationId
    ? (ctx.db.normalizeId("users", payer.userId) ?? undefined)
    : undefined;
}

type PostPlan = {
  organizationId: Id<"organizations">;
  levels: LevelsInForce;
  levelsKey: string;
  ownerName: string;
  payerUserId?: Id<"users">;
};

/** What a post needs to know before it is checked: the mate in the channel, the levels for its readers, the payer. */
export const planPost = internalQuery({
  args: { mateId: v.id("mates"), channelId: v.id("mateChannels"), requesterId: v.optional(v.string()) },
  handler: async (ctx, { mateId, channelId, requesterId }): Promise<PostPlan> => {
    const { mate, principal } = await callingMate(ctx, mateId);
    const channel = await channelFor(ctx, mate, channelId);
    if (!(await memberRow(ctx, channelId, principal.id))) throw new ConvexError("You are not in this channel.");
    if (requesterId) requireRequester(mate, requesterId);
    const levels = await levelsInForce(ctx, mate, channelId, requesterId);
    const payerUserId = await turnPayer(ctx, channel, mate._id);
    return {
      organizationId: mate.organizationId,
      levels,
      levelsKey: levelsKey(levels),
      ownerName: await principalName(ctx, userPrincipal(mate.organizationId, mate.ownerId)),
      ...(payerUserId ? { payerUserId } : {}),
    };
  },
});

type Posted = { status: "posted"; eventId: Id<"mateChannelEvents">; seq: number; woke: number; wakes: WakeOutcome[] };

/**
 * Append the mate's message and wake whom it addresses, if the levels are
 * still the ones it was checked against; otherwise nothing is written and
 * the caller checks again.
 */
export const commitPost = internalMutation({
  args: { ...postArgs, levelsKey: v.string() },
  handler: async (ctx, args): Promise<Posted | { status: "changed" }> => {
    const { mate, principal } = await callingMate(ctx, args.mateId);
    await channelFor(ctx, mate, args.channelId);
    if (levelsKey(await levelsInForce(ctx, mate, args.channelId, args.requesterId)) !== args.levelsKey) return { status: "changed" };
    const appended = await appendMessage(ctx, args.channelId, principal, args.text, {
      hop: Number.isInteger(args.hop) && args.hop >= 0 ? args.hop : 0,
      ...(args.budgetEventId ? { budgetEventId: args.budgetEventId } : {}),
      ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
    });
    // A post from the owner's own 1:1 turn (post_in_channel, no requester, the
    // turn's budget) carries their answer back: every word their mates here
    // carried to them is answered, whichever one brought the answer.
    if (!args.requesterId && args.budgetEventId?.startsWith(`turn:${mate._id}:`)) {
      await ownerAnswered(ctx, await memberRows(ctx, args.channelId), { id: userPrincipal(mate.organizationId, mate.ownerId), kind: "user" });
    }
    // From the owner's own 1:1 turn (post_in_channel), what it asks comes back there.
    const fromOneToOne = !args.requesterId && (args.budgetEventId?.startsWith(`turn:${mate._id}:`) ?? false);
    const inRequest = args.requestId ? ctx.db.normalizeId("mateRequests", args.requestId) : null;
    const { wakes } = await routeAppended(ctx, appended, args.text.trim(), mate.name, {
      ...(inRequest ? { inRequest } : {}),
      ...(fromOneToOne ? { fromOneToOne } : {}),
    });
    return { status: "posted", eventId: appended.eventId, seq: appended.seq, woke: wakes.filter((w) => w.woken).length, wakes };
  },
});

type HoldReason = "blocked_fields" | "check_failed";
export type Held = {
  status: "held";
  reason: HoldReason;
  found: FieldKind[];
  /** What each found kind is, for the mate's tool to say. */
  labels: string[];
  scope: Scope;
  level: Level;
  eventId: Id<"mateChannelEvents">;
  seq: number;
};

/**
 * Record a post the check held back, as a channel.share: it is data
 * refused to these readers at the level in force, which is what a share
 * event audits. The body says what kind of detail, never the text,
 * since every member reads the event.
 */
export const holdPost = internalMutation({
  args: {
    mateId: v.id("mates"),
    channelId: v.id("mateChannels"),
    requesterId: v.optional(v.string()),
    reason: v.union(v.literal("blocked_fields"), v.literal("check_failed")),
    found: v.array(v.string()),
    scope: scopeValidator,
    level: levelValidator,
  },
  handler: async (ctx, args): Promise<{ eventId: Id<"mateChannelEvents">; seq: number }> => {
    const { mate, principal } = await callingMate(ctx, args.mateId);
    await channelFor(ctx, mate, args.channelId);
    const owner = (await principalName(ctx, userPrincipal(mate.organizationId, mate.ownerId))) || "its owner";
    const labels = args.found.filter((k): k is FieldKind => typeof k === "string").map((k) => fieldLabel(k));
    const body =
      args.reason === "check_failed"
        ? `Held back a message from ${mate.name}: it could not be checked against ${owner}'s sharing settings.`
        : `Held back a message from ${mate.name}: it named ${labels.length ? labels.join(", ") : `${args.scope} details`}, which ${owner}'s sharing settings keep from this channel.`;
    return await appendEvent(ctx, args.channelId, principal, {
      type: "channel.share",
      body,
      attrs: {
        scope: args.scope,
        level: args.level,
        reason: args.reason === "check_failed" ? HELD_UNCHECKED : HELD,
        ...(args.requesterId ? { targetId: args.requesterId } : {}),
      },
    });
  },
});

/**
 * A mate posts in a channel it is in (post_to_channel), as itself: the
 * sender is the mate's principal, the kind agent. `hop`, `budgetEventId`
 * and `requesterId` are the trusted context of the wake its turn answers
 * (Flue binds them from the wake's attributes, never from the model). The
 * post wakes whom it addresses.
 *
 * Where the channel's readers may not see everything (some scope below
 * full for them), one small model call (registry site
 * `channels.output_check`, billed to the turn's payer) checks the text
 * first. A post it flags, or one it could not check (a timeout, an error,
 * an answer that is not a verdict), is not appended: a channel.share event
 * records the hold and the mate's tool is told to rephrase. Where nothing
 * is blocked, no check runs.
 */
export const postForAgent = action({
  args: { secret: v.string(), ...postArgs },
  handler: async (ctx, { secret, ...args }): Promise<Posted | Held> => {
    requireServerSecret(secret);
    for (let attempt = 0; attempt < POST_ATTEMPTS; attempt++) {
      const screened = await screenText(ctx, {
        mateId: args.mateId,
        channelId: args.channelId,
        text: args.text,
        ...(args.requesterId ? { requesterId: args.requesterId } : {}),
      });
      if (screened.status === "held") return screened;
      const posted: Posted | { status: "changed" } = await ctx.runMutation(internal.mates.channelAgents.commitPost, {
        ...args,
        levelsKey: screened.levelsKey,
      });
      if (posted.status === "posted") return posted;
    }
    throw new ConvexError("Who can read this channel changed while the message was being checked. Post it again.");
  },
});

/**
 * The output check for any text a mate puts where others read (a post, a
 * request's answer, a question back, a reason for declining): the levels
 * in force for the channel's readers now and the requester's grants; where
 * one is below full, one small model call. Held text is recorded as a
 * channel.share and returned as Held; text that may go returns the levels
 * it was checked against.
 */
export async function screenText(
  ctx: ActionCtx,
  args: { mateId: Id<"mates">; channelId: Id<"mateChannels">; text: string; requesterId?: string },
): Promise<{ status: "ok"; levelsKey: string } | Held> {
  const plan: PostPlan = await ctx.runQuery(internal.mates.channelAgents.planPost, {
    mateId: args.mateId,
    channelId: args.channelId,
    ...(args.requesterId ? { requesterId: args.requesterId } : {}),
  });
  if (!needsCheck(plan.levels)) return { status: "ok", levelsKey: plan.levelsKey };
  let verdict: Verdict | null = null;
  try {
    const result = await aiComplete<unknown>(ctx, {
      siteKey: "channels.output_check",
      organizationId: plan.organizationId,
      ...(plan.payerUserId ? { userId: plan.payerUserId } : {}),
      messages: checkMessages({ ownerName: plan.ownerName, levels: plan.levels, text: args.text }),
      json: true,
      temperature: 0,
      maxTokens: CHECK_MAX_TOKENS,
      timeoutMs: CHECK_TIMEOUT_MS,
      title: `${PRODUCT_NAME} channel output check`,
    });
    verdict = readVerdict(result.parsed, plan.levels);
  } catch (error) {
    console.error(`[channels] output check failed in ${args.channelId}; holding the text`, error);
  }
  if (verdict && !verdict.held) return { status: "ok", levelsKey: plan.levelsKey };
  const reason: HoldReason = verdict ? "blocked_fields" : "check_failed";
  const found = verdict?.held ? verdict.found : [];
  const scope = holdScope(found, plan.levels);
  const level = plan.levels[scope];
  const held: { eventId: Id<"mateChannelEvents">; seq: number } = await ctx.runMutation(internal.mates.channelAgents.holdPost, {
    mateId: args.mateId,
    channelId: args.channelId,
    ...(args.requesterId ? { requesterId: args.requesterId } : {}),
    reason,
    found,
    scope,
    level,
  });
  return { status: "held", reason, found, labels: found.map((kind) => fieldLabel(kind)), scope, level, ...held };
}

/** The most channels list_channels names: a mate is in at most LIMITS.OPEN_CHANNELS_PER_AGENT. */
const LISTED_FOR_AGENT = 50;

/**
 * The channels a mate is in, for its 1:1 conversation (list_channels,
 * post_in_channel): each one's id, what it is called (a direct channel
 * with no name, by who else is in it), its type and what it is about.
 */
/**
 * The audience of a channel as its members are now (lib/matePolicy.ts
 * audienceFor), for the Flue side's audience rule: a plugin call in a
 * channel is refused once anyone but the owner and their mates is in it.
 */
export const audienceForAgent = query({
  args: { secret: v.string(), mateId: v.id("mates"), channelId: v.id("mateChannels") },
  handler: async (ctx, { secret, mateId, channelId }): Promise<Audience> => {
    requireServerSecret(secret);
    const { mate } = await memberMate(ctx, mateId, channelId);
    return await channelAudience(ctx, channelId, mate.ownerId);
  },
});

export const listForAgent = query({
  args: { secret: v.string(), mateId: v.id("mates") },
  handler: async (ctx, { secret, mateId }) => {
    requireServerSecret(secret);
    const { mate, principal } = await callingMate(ctx, mateId);
    const rows = await ctx.db
      .query("mateChannelMembers")
      .withIndex("by_principal", (q) => q.eq("principalId", principal.id))
      .take(LISTED_FOR_AGENT);
    const out: {
      channelId: Id<"mateChannels">;
      name: string | null;
      title: string;
      type: "public" | "private" | "direct";
      purpose: string | null;
      members: string[];
    }[] = [];
    for (const row of rows) {
      const channel = await ctx.db.get(row.channelId);
      if (!channel || channel.organizationId !== mate.organizationId) continue;
      // Who else is in it, people and mates by name, so the mate can see who it already shares a room with.
      const others = (
        await ctx.db
          .query("mateChannelMembers")
          .withIndex("by_channel", (q) => q.eq("channelId", channel._id))
          .take(20)
      ).filter((m) => m.principalId !== principal.id);
      const members = (
        await Promise.all(
          others.map(async (m) => {
            const name = await principalName(ctx, m.principalId);
            return name ? `${name} (${m.kind === "agent" ? "mate" : "person"})` : "";
          }),
        )
      ).filter(Boolean);
      const title = channel.name || members.map((m) => m.replace(/ \((mate|person)\)$/, "")).join(", ") || "a direct channel";
      out.push({ channelId: channel._id, name: channel.name ?? null, title, type: channel.type, purpose: channel.purpose ?? null, members });
    }
    return out;
  },
});

/**
 * The latest page of a channel for a mate in it (read_channel): from its
 * join on, as any member reads, newest last, with every sender named and
 * marked a person or a mate. With `after` (the catch-up's cursor, set by
 * Flue, never the model) the page is the newest `limit` events past it,
 * and `omitted` says how many between the cursor and the page were left
 * out.
 */
export const readForAgent = query({
  args: { secret: v.string(), mateId: v.id("mates"), channelId: v.id("mateChannels"), limit: v.optional(v.number()), after: v.optional(v.number()) },
  handler: async (ctx, { secret, mateId, channelId, limit, after }) => {
    requireServerSecret(secret);
    const { mate, principal } = await callingMate(ctx, mateId);
    const channel = await channelFor(ctx, mate, channelId);
    const take = Math.min(READ_MAX, Math.max(1, Math.floor(limit ?? READ_FOR_AGENT_DEFAULT)));
    const events =
      after === undefined
        ? await readEvents(ctx, channelId, principal.id, { after: Math.max(0, channel.lastSeq - take), limit: take })
        : await readEvents(ctx, channelId, principal.id, { after, limit: take, newest: true });
    let omitted = 0;
    if (after !== undefined && events.length > 0) {
      const member = await memberRow(ctx, channelId, principal.id);
      omitted = Math.max(0, events[0].seq - Math.max(Math.floor(after) + 1, member?.historyFromSeq ?? 0));
    }
    const names = new Map<PrincipalId, string>();
    const nameOf = async (id: PrincipalId) => {
      if (!names.has(id)) names.set(id, await principalName(ctx, id));
      return names.get(id) ?? "";
    };
    const page = [];
    for (const event of events) {
      const said = event.type === "channel.message" || event.type === "channel.report";
      page.push({
        seq: event.seq,
        type: event.type,
        from: await nameOf(event.senderId),
        fromKind: event.senderKind,
        ...(event.senderId === principal.id ? { you: true } : {}),
        ...(said ? { text: event.body ?? "" } : { detail: await eventDetail(ctx, event) }),
        at: event.createdAt,
      });
    }
    return {
      type: channel.type,
      ...(channel.name ? { name: channel.name } : {}),
      ...(channel.purpose ? { purpose: channel.purpose } : {}),
      events: page,
      lastSeq: channel.lastSeq,
      ...(after !== undefined ? { omitted } : {}),
    };
  },
});

/**
 * A mate opens a channel from its 1:1 conversation (open_channel) and the
 * mates it names are woken. The origin is always the mate's own 1:1, whose
 * id is the mate's: the request names no conversation. `budgetEventId` is
 * the turn budget the opening draws on, chosen by Flue from the 1:1
 * delivery in front of the model (apps/agents/flue src/mate-channel.ts
 * openingBudget): `turn:<mateId>:<submissionId>` for an owner's message,
 * so every channel one message opens shares its budget; none for a turn
 * no human started, which leaves the channel on the agent-only hourly cap.
 */
export const openForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    type: v.union(v.literal("private"), v.literal("direct")),
    name: v.optional(v.string()),
    purpose: v.string(),
    members: v.array(v.string()),
    budgetEventId: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, type, name, purpose, members, budgetEventId }) => {
    requireServerSecret(secret);
    const { mate, principal } = await callingMate(ctx, mateId);
    // A direct channel with exactly these members that this mate is already
    // in is the conversation to continue, not to double: the purpose is
    // posted there, which wakes its mates as a message does.
    if (type === "direct") {
      const existing = await directChannelWith(ctx, mate, principal, members);
      if (existing) {
        const text = cleanText(purpose, 4000, "A purpose") ?? "Hello again.";
        const others = (await ctx.db.query("mateChannelMembers").withIndex("by_channel", (q) => q.eq("channelId", existing._id)).take(20))
          .filter((m) => m.principalId !== principal.id && m.power >= POWER.PARTICIPANT)
          .map((m) => m.principalId);
        if ((await ctx.db.get(mate.organizationId))?.mateRouting === "requests") {
          const wakes = await askFromOneToOne(ctx, existing, mate, text, others);
          return { ok: true as const, channelId: existing._id, members: others, woke: wakes.filter((w) => w.woken).length, wakes, reused: true as const };
        }
        const appended = await appendMessage(ctx, existing._id, principal, text, { hop: 0, ...(budgetEventId ? { budgetEventId } : {}) });
        const { wakes } = await routeAppended(ctx, appended, text, mate.name, { fromOneToOne: true });
        return { ok: true as const, channelId: existing._id, members: others, woke: wakes.filter((w) => w.woken).length, wakes, reused: true as const };
      }
    }
    const created = await createChannel(ctx, principal, { type, name, purpose, members, originConversationId: mate._id });
    if (!created.ok) return created;
    const channel = await ctx.db.get(created.channelId);
    if (!channel) throw new ConvexError("Channel not found");
    if ((await ctx.db.get(mate.organizationId))?.mateRouting === "requests") {
      const wakes = await askFromOneToOne(ctx, channel, mate, channel.purpose ?? purpose, created.addressed);
      return { ok: true as const, channelId: created.channelId, members: created.members, woke: wakes.filter((w) => w.woken).length, wakes };
    }
    const what = type === "direct" ? "a direct channel" : `the private channel "${channel.name ?? ""}"`;
    const wakes = await wakeAddressed(ctx, {
      channel,
      sender: principal,
      causeId: `open:${channel._id}`,
      addressed: created.addressed,
      hop: 0,
      chain: false,
      ...(budgetEventId ? { budgetEventId } : {}),
      signal: {
        type: "channel.opened",
        body: `${mate.name} opened ${what} with you. Purpose: ${channel.purpose ?? purpose}`,
        attributes: { from: mate.name, fromKind: "agent", channelType: type },
      },
    });
    return { ok: true as const, channelId: created.channelId, members: created.members, woke: wakes.filter((w) => w.woken).length, wakes };
  },
});

/**
 * The direct channel this mate is in whose taking part members are exactly
 * it and the named ones, the newest when there are several. One another
 * mate opened from its own 1:1 is not this mate's to continue (its
 * report_back belongs there); one nobody opened that way becomes this
 * mate's to report from.
 */
async function directChannelWith(
  ctx: MutationCtx,
  mate: Doc<"mates">,
  principal: Principal,
  named: readonly string[],
): Promise<Doc<"mateChannels"> | null> {
  const wanted = new Set([principal.id, ...named.filter((id) => id !== principal.id)]);
  const mine = await ctx.db.query("mateChannelMembers").withIndex("by_principal", (q) => q.eq("principalId", principal.id)).take(LISTED_FOR_AGENT);
  let found: Doc<"mateChannels"> | null = null;
  for (const row of mine) {
    const channel = await ctx.db.get(row.channelId);
    if (!channel || channel.type !== "direct" || channel.organizationId !== mate.organizationId) continue;
    if (channel.originConversationId && channel.originConversationId !== mate._id) continue;
    const rows = await ctx.db.query("mateChannelMembers").withIndex("by_channel", (q) => q.eq("channelId", channel._id)).take(20);
    const taking = new Set(rows.filter((m) => m.power >= POWER.PARTICIPANT).map((m) => m.principalId));
    if (taking.size !== wanted.size || [...wanted].some((id) => !taking.has(id))) continue;
    if (!found || channel.createdAt > found.createdAt) found = channel;
  }
  if (found && !found.originConversationId) {
    await ctx.db.patch(found._id, { originConversationId: mate._id });
    found = { ...found, originConversationId: mate._id };
  }
  return found;
}

/**
 * The mate that opened a channel from its 1:1 conversation reports the
 * result there (report_back): a channel.report event in the channel, and
 * a wake of the 1:1 (its id is the mate's) with the summary and no channel
 * context. Any other mate, or a channel no 1:1 opened, is refused.
 */
export const reportBackForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    channelId: v.id("mateChannels"),
    summary: v.string(),
    budgetEventId: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, channelId, summary, budgetEventId }) => {
    requireServerSecret(secret);
    const { mate, principal } = await callingMate(ctx, mateId);
    const channel = await channelFor(ctx, mate, channelId);
    if (channel.createdBy !== principal.id || channel.originConversationId !== mate._id) {
      throw new ConvexError("Only the mate that opened this channel from its owner's conversation reports back.");
    }
    if (!(await memberRow(ctx, channelId, principal.id))) throw new ConvexError("You are not in this channel.");
    const text = cleanText(summary, REPORT_MAX, "A report");
    if (!text) throw new ConvexError("Write the report first.");
    const { eventId, seq } = await appendEvent(ctx, channelId, principal, {
      type: "channel.report",
      body: text,
      ...(budgetEventId ? { attrs: { budgetEventId } } : {}),
    });
    const woke = await wakeOrigin(ctx, { mate, channel, eventId, seq, summary: text, ...(budgetEventId ? { budgetEventId } : {}) });
    // The work is done: agent posts here wake only who they mention now, until a person posts.
    await ctx.db.patch(channelId, { reportedAt: Date.now() });
    return { eventId, seq, woke };
  },
});

type Told = { status: "told"; eventId: Id<"mateChannelEvents">; seq: number; woke: boolean } | { status: "open"; since: number };

/**
 * Carry something from a channel to the mate's owner (tell_owner, docs/
 * mate-channels.md "Reaching the owner"): a question only they can
 * answer, or something to pass on. It is a channel.notify event, so the
 * channel and the audit log show that it went, and a wake of the mate's
 * 1:1 conversation, where its owner reads it as any message (and on
 * Telegram or Slack when they linked one). Any mate in the channel may,
 * not only the opener; the requester is the wake's, named so the owner
 * knows who asks. One at a time: while one is open (`notifiedOwnerAt`,
 * cleared when the owner posts here or the mate posts from the owner's
 * own turn, or after NOTIFY_OPEN_MS) the next is refused, which is what
 * keeps a channel from spending an owner's credits on wake after wake.
 */
export const tellOwnerForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    channelId: v.id("mateChannels"),
    message: v.string(),
    requesterId: v.string(),
    budgetEventId: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, channelId, message, requesterId, budgetEventId }): Promise<Told> => {
    requireServerSecret(secret);
    const { mate, principal } = await callingMate(ctx, mateId);
    const channel = await channelFor(ctx, mate, channelId);
    const member = await memberRow(ctx, channelId, principal.id);
    if (!member) throw new ConvexError("You are not in this channel.");
    requireRequester(mate, requesterId);
    const text = cleanText(message, NOTIFY_MAX, "A message");
    if (!text) throw new ConvexError("Write the message first.");
    const now = Date.now();
    if (member.notifiedOwnerAt !== undefined && now - member.notifiedOwnerAt < NOTIFY_OPEN_MS) {
      return { status: "open", since: member.notifiedOwnerAt };
    }
    const { eventId, seq } = await appendEvent(ctx, channelId, principal, {
      type: "channel.notify",
      body: text,
      attrs: { targetId: userPrincipal(mate.organizationId, mate.ownerId), ...(budgetEventId ? { budgetEventId } : {}) },
    });
    const from = await principalName(ctx, requesterId as PrincipalId);
    const woke = await wakeOwner(ctx, {
      mate,
      channel,
      seq,
      ...(budgetEventId ? { budgetEventId } : {}),
      signal: {
        type: "channel.notify",
        body: text,
        attributes: { ...(from ? { from } : {}), requesterId },
        idempotencyKey: `notify:${eventId}`,
      },
    });
    await ctx.db.patch(member._id, { notifiedOwnerAt: now, notifiedOwnerReadAt: undefined });
    return { status: "told", eventId, seq, woke };
  },
});
