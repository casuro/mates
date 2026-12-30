import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { shapeOf } from "../lib/agentLooks";
import { avatarOf, type MateAvatar } from "../lib/mateAvatar";
import { requireServerSecret } from "../lib/serverSecret";
import {
  LIMITS,
  POWER,
  POWER_TO,
  agentPrincipal,
  parsePrincipal,
  userPrincipal,
  type ChannelEventType,
  type ChannelType,
  type PrincipalId,
} from "../lib/mateChannels";
import {
  BODY_MAX,
  MEMBERS_MAX,
  NAME_MAX,
  PURPOSE_MAX,
  addressedAgents,
  capPower,
  channelSlug,
  cleanText,
  inviteRefusal,
  parseMentions,
  readWindow,
  removeRefusal,
  type AppendTrusted,
  type Appended,
  type ChannelEvent,
  type Channels,
  type CreateOptions,
  type Created,
  type EventAttrs,
  type Member,
  type MemberReason,
  type Principal,
  type Refused,
} from "../lib/mateRooms";
import { activeMember, isActiveMember, ownedMate } from "./index";
import { reachableMate } from "./reach";
import { closeForDeleted, closeForRemoved, receivingMate, routeAppended } from "./requests";

// The room service: channels, their
// members and their event log. Every write goes through appendEvent, which
// numbers the event in the same mutation that writes it, and every sender
// is a principal trusted code resolved - the signed-in user here, a mate
// named by the server secret in the *ForAgent functions - never a field of
// the input. A post wakes the mates it addresses (channelWake.ts); a mate's
// own posts, opens and reports come in through channelAgents.ts.

type Ctx = QueryCtx | MutationCtx;
type MemberRow = Doc<"mateChannelMembers">;

const DAY_MS = 24 * 60 * 60 * 1000;
// What one call lists at most. A channel's members and a person's channels
// are small; this keeps a read bounded if one is not.
const LISTED_MAX = 500;
// A target id written into a denial is the caller's text: kept short.
const TARGET_ID_MAX = 200;
// How many of a direct channel's members a listing names it after.
const DIRECT_NAMED_MAX = 6;
// How many members a public channel's row shows the faces of.
const FACES_MAX = 3;

/** A member-to-be, resolved by trusted code: who they are, and for a mate who owns it. */
type Resolved =
  | { id: PrincipalId; kind: "user"; userId: Id<"users"> }
  | { id: PrincipalId; kind: "agent"; mateId: Id<"mates">; ownerId: Id<"users"> };

const NOT_FOUND = "Channel not found";

// --- Events ---

/**
 * The one way an event enters a channel: the channel's lastSeq goes up by
 * one and the event takes it, in this mutation, so two writers conflict
 * and retry rather than share a seq. The sender is whoever trusted code
 * says it is. Exported for the trusted writers of other event types (a
 * share from a data tool, an approval, a report back); messages go through
 * appendMessage.
 */
export async function appendEvent(
  ctx: MutationCtx,
  channelId: Id<"mateChannels">,
  sender: Principal,
  event: { type: ChannelEventType; body?: string; attrs?: EventAttrs },
): Promise<{ eventId: Id<"mateChannelEvents">; seq: number; channel: Doc<"mateChannels"> }> {
  const channel = await ctx.db.get(channelId);
  if (!channel) throw new ConvexError(NOT_FOUND);
  const seq = channel.lastSeq + 1;
  await ctx.db.patch(channelId, { lastSeq: seq });
  const eventId = await ctx.db.insert("mateChannelEvents", {
    organizationId: channel.organizationId,
    channelId,
    seq,
    type: event.type,
    senderId: sender.id,
    senderKind: sender.kind,
    ...(event.body !== undefined ? { body: event.body } : {}),
    ...(event.attrs ? { attrs: event.attrs } : {}),
    createdAt: Date.now(),
  });
  return { eventId, seq, channel: { ...channel, lastSeq: seq } };
}

/**
 * A refusal outside any channel: no channelId, seq 0, its own type so
 * audit filters never mix it with shares. Callers return rather than throw
 * after writing one, or the row would be rolled back with the mutation.
 */
export async function recordDenied(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  sender: Principal,
  type: "directory.denied" | "dispatch.denied",
  attrs: EventAttrs,
): Promise<Id<"mateChannelEvents">> {
  return await ctx.db.insert("mateChannelEvents", {
    organizationId,
    seq: 0,
    type,
    senderId: sender.id,
    senderKind: sender.kind,
    attrs: { ...attrs, ...(attrs.targetId ? { targetId: attrs.targetId.slice(0, TARGET_ID_MAX) } : {}) },
    createdAt: Date.now(),
  });
}

/**
 * A message from a member. An observer who posts becomes a participant
 * first, and a human message starts a new turn budget at hop 0. The
 * caller wakes `addressed`: that is where step 3's wake goes, after this
 * returns, never from inside it, so a refused wake cannot undo the message.
 */
export async function appendMessage(
  ctx: MutationCtx,
  channelId: Id<"mateChannels">,
  sender: Principal,
  body: string,
  trusted: AppendTrusted = {},
): Promise<Appended> {
  const text = cleanText(body, BODY_MAX, "A message");
  if (!text) throw new ConvexError("Write a message first.");
  const channel = await ctx.db.get(channelId);
  if (!channel) throw new ConvexError(NOT_FOUND);
  const member = await memberRow(ctx, channelId, sender.id);
  if (!member) throw new ConvexError("You are not in this channel.");
  const human = sender.kind === "user";

  // A person posting reopens a channel whose work was reported back.
  if (human && channel.reportedAt !== undefined) await ctx.db.patch(channel._id, { reportedAt: undefined });

  if (human && member.power < POWER.PARTICIPANT) {
    await ctx.db.patch(member._id, { power: POWER.PARTICIPANT });
    await appendEvent(ctx, channelId, sender, {
      type: "channel.member",
      attrs: { targetId: sender.id, reason: memberReason(`power:${POWER.PARTICIPANT}`) },
    });
  }

  const members = await membersOf(ctx, channelId);
  // A person posting answers what their own mates carried to them from here (tell_owner).
  if (human) await ownerAnswered(ctx, members, sender);
  const mentions = text.includes("@")
    ? parseMentions(text, await Promise.all(members.map(async (m) => ({ principalId: m.principalId, name: await displayName(ctx, m) }))))
    : [];
  const hop = human ? 0 : (trusted.hop ?? 0);
  const budgetEventId = human ? undefined : trusted.budgetEventId;
  const { eventId, seq } = await appendEvent(ctx, channelId, sender, {
    type: "channel.message",
    body: text,
    attrs: {
      hop,
      ...(mentions.length ? { mentions } : {}),
      ...(budgetEventId ? { budgetEventId } : {}),
      ...(trusted.idempotencyKey && !human ? { idempotencyKey: trusted.idempotencyKey } : {}),
    },
  });
  return {
    eventId,
    seq,
    channelId,
    sender,
    human,
    mentions,
    addressed: addressedAgents(channel.type, sender.id, members, mentions, !human && channel.reportedAt !== undefined),
    hop,
    ...(human ? { budgetEventId: eventId } : budgetEventId ? { budgetEventId } : {}),
  };
}

// A reason is one of a few words; this keeps callers to them.
function memberReason(reason: MemberReason): string {
  return reason;
}

/**
 * Clears the open word to its owner (tell_owner, `notifiedOwnerAt`) of
 * every mate of `owner` among the members: the owner has answered here.
 */
export async function ownerAnswered(ctx: MutationCtx, members: MemberRow[], owner: Principal): Promise<void> {
  const parsed = parsePrincipal(owner.id);
  const userId = parsed?.kind === "user" ? ctx.db.normalizeId("users", parsed.userId) : null;
  if (!userId) return;
  for (const m of members) {
    if (m.kind !== "agent" || m.notifiedOwnerAt === undefined || !m.mateId) continue;
    const mate = await ctx.db.get(m.mateId);
    if (mate?.ownerId === userId) await ctx.db.patch(m._id, { notifiedOwnerAt: undefined, notifiedOwnerReadAt: undefined });
  }
}

// --- Members ---

export async function memberRow(ctx: Ctx, channelId: Id<"mateChannels">, principalId: PrincipalId): Promise<MemberRow | null> {
  return await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_channel_principal", (q) => q.eq("channelId", channelId).eq("principalId", principalId))
    .first();
}

/** A channel's member rows, for the agents' side (channelAgents.ts). */
export async function memberRows(ctx: Ctx, channelId: Id<"mateChannels">): Promise<MemberRow[]> {
  return await membersOf(ctx, channelId);
}

export async function membersOf(ctx: Ctx, channelId: Id<"mateChannels">): Promise<MemberRow[]> {
  return await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_channel", (q) => q.eq("channelId", channelId))
    .take(LISTED_MAX);
}

export async function displayName(ctx: Ctx, member: MemberRow): Promise<string> {
  const row = member.kind === "agent" ? member.mateId && (await ctx.db.get(member.mateId)) : member.userId && (await ctx.db.get(member.userId));
  if (!row) return "";
  return "name" in row ? row.name : personName(row);
}

const personName = (user: Doc<"users">): string => [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email || "";

/**
 * How a member is drawn: their name, and a mate's look (its mascot) or a
 * person's picture. Only what the room already shows of them: a mate's
 * look is cosmetic, and a picture is the one their sign-in carries.
 */
export type MemberFace = {
  name: string;
  look?: { color?: string; texture?: string; shape?: string; avatar: MateAvatar | null };
  imageUrl?: string;
};

async function faceOf(ctx: Ctx, member: MemberRow): Promise<MemberFace> {
  if (member.kind === "agent") {
    const mate = member.mateId ? await ctx.db.get(member.mateId) : null;
    if (!mate) return { name: "" };
    return {
      name: mate.name,
      look: {
        ...(mate.color ? { color: mate.color } : {}),
        ...(mate.texture ? { texture: mate.texture } : {}),
        shape: shapeOf(mate),
        avatar: await avatarOf(ctx, mate),
      },
    };
  }
  const user = member.userId ? await ctx.db.get(member.userId) : null;
  return { name: user ? personName(user) : "", ...(user?.imageUrl ? { imageUrl: user.imageUrl } : {}) };
}

/** A mate member's owner, by first name, and whether that is the reader. */
async function mateOwnerFor(ctx: Ctx, member: MemberRow, readerId: Id<"users">): Promise<{ ownerName: string; ownerIsYou: boolean }> {
  const mate = member.mateId ? await ctx.db.get(member.mateId) : null;
  const owner = mate ? await ctx.db.get(mate.ownerId) : null;
  const ownerName = owner?.firstName?.trim() || [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim() || owner?.email || "";
  return { ownerName, ownerIsYou: mate?.ownerId === readerId };
}

/**
 * Who a principal id names, when the caller (a person, or a mate named by
 * its owner) may bring them into a channel: a mate the caller can reach
 * (the one check), or an active member of the org. Null otherwise,
 * with no word on whether the mate exists.
 */
async function resolveMember(
  ctx: Ctx,
  organizationId: Id<"organizations">,
  callerOwnerId: Id<"users">,
  principalId: string,
  /** A receiving mate named by trusted code (a request): reachable whatever its discoverability. */
  receiving = false,
): Promise<Resolved | null> {
  const parsed = parsePrincipal(principalId);
  if (!parsed || parsed.organizationId !== organizationId) return null;
  if (parsed.kind === "user") {
    const userId = ctx.db.normalizeId("users", parsed.userId);
    if (!userId || !(await isActiveMember(ctx, organizationId, userId))) return null;
    return { id: userPrincipal(organizationId, userId), kind: "user", userId };
  }
  const mateId = ctx.db.normalizeId("mates", parsed.mateId);
  const found = mateId && receiving ? await ctx.db.get(mateId) : null;
  const mate =
    found && found.organizationId === organizationId && (await isActiveMember(ctx, organizationId, found.ownerId))
      ? found
      : mateId && !receiving
        ? await reachableMate(ctx, { organizationId, ownerId: callerOwnerId }, mateId)
        : null;
  if (!mate) return null;
  return { id: agentPrincipal(organizationId, mate._id), kind: "agent", mateId: mate._id, ownerId: mate.ownerId };
}

/**
 * A new member row, joined now: they read from the next event on (Matrix
 * history visibility), which is the channel.member event written here.
 */
async function addMember(
  ctx: MutationCtx,
  channelId: Id<"mateChannels">,
  member: Resolved,
  power: number,
  by: Principal,
  reason: MemberReason,
): Promise<void> {
  const channel = await ctx.db.get(channelId);
  if (!channel) throw new ConvexError(NOT_FOUND);
  await ctx.db.insert("mateChannelMembers", {
    organizationId: channel.organizationId,
    channelId,
    principalId: member.id,
    kind: member.kind,
    ...(member.kind === "user" ? { userId: member.userId } : { mateId: member.mateId }),
    power: capPower(member.kind, power),
    joinedAt: Date.now(),
    historyFromSeq: channel.lastSeq + 1,
  });
  await appendEvent(ctx, channelId, by, { type: "channel.member", attrs: { targetId: member.id, reason: memberReason(reason) } });
}

/** An agent is never in a channel without its owner: the owner watches at power 0 unless already in. */
async function addOwnerObserver(
  ctx: MutationCtx,
  channelId: Id<"mateChannels">,
  organizationId: Id<"organizations">,
  ownerId: Id<"users">,
  by: Principal,
): Promise<void> {
  const owner = userPrincipal(organizationId, ownerId);
  if (await memberRow(ctx, channelId, owner)) return;
  await addMember(ctx, channelId, { id: owner, kind: "user", userId: ownerId }, POWER.OBSERVER, by, "observe");
}

async function isOrgAdmin(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<boolean> {
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", organizationId).eq("userId", userId))
    .first();
  return membership?.status === "active" && (membership.role === "admin" || membership.role === "owner");
}

/** The user behind a principal: themselves, or an agent's owner. */
async function ownerOf(ctx: Ctx, principal: Principal): Promise<Id<"users"> | null> {
  const parsed = parsePrincipal(principal.id);
  if (!parsed || parsed.kind !== principal.kind) return null;
  if (parsed.kind === "user") return ctx.db.normalizeId("users", parsed.userId);
  const mateId = ctx.db.normalizeId("mates", parsed.mateId);
  return mateId ? ((await ctx.db.get(mateId))?.ownerId ?? null) : null;
}

/** A member's power as an action sees it: an org admin counts as the channel's owner. */
async function effectivePower(ctx: Ctx, channel: Doc<"mateChannels">, by: Principal): Promise<{ power: number | null; orgAdmin: boolean; userId: Id<"users"> | null }> {
  const member = await memberRow(ctx, channel._id, by.id);
  const userId = by.kind === "user" ? await ownerOf(ctx, by) : null;
  const orgAdmin = userId ? await isOrgAdmin(ctx, channel.organizationId, userId) : false;
  const power = orgAdmin ? POWER.OWNER : (member?.power ?? null);
  return { power, orgAdmin, userId };
}

// --- The service (lib/mateRooms.ts Channels) ---

/**
 * Open a channel. A user may open any type and owns it; a mate may
 * open private and direct ones only, at participant power, within its
 * daily and open caps, and pays for them through its owner. Every named
 * member is checked before anything is written; a refused one is audited
 * as directory.denied and the whole open fails, and so does a named mate
 * already at its open cap.
 */
export async function createChannel(ctx: MutationCtx, creator: Principal, opts: CreateOptions): Promise<Created | Refused> {
  const parsed = parsePrincipal(creator.id);
  if (!parsed || parsed.kind !== creator.kind) throw new ConvexError("Unknown creator");
  const organizationId = parsed.organizationId;
  let ownerId: Id<"users">;
  let self: Resolved;
  if (parsed.kind === "user") {
    const userId = ctx.db.normalizeId("users", parsed.userId);
    if (!userId || !(await isActiveMember(ctx, organizationId, userId))) throw new ConvexError("Not authorized for this organization");
    ownerId = userId;
    self = { id: creator.id, kind: "user", userId };
  } else {
    const mateId = ctx.db.normalizeId("mates", parsed.mateId);
    const mate = mateId ? await ctx.db.get(mateId) : null;
    if (!mate || mate.organizationId !== organizationId || !(await isActiveMember(ctx, organizationId, mate.ownerId))) {
      throw new ConvexError("This mate cannot open channels.");
    }
    if (opts.type === "public") throw new ConvexError("Mates cannot open public channels. Ask your owner to open one.");
    await requireAgentCaps(ctx, creator.id);
    ownerId = mate.ownerId;
    self = { id: creator.id, kind: "agent", mateId: mate._id, ownerId };
  }

  const type: ChannelType = opts.type;
  if (type !== "public" && type !== "private" && type !== "direct") throw new ConvexError("Unknown channel type");
  const name = type === "direct" ? undefined : cleanText(channelSlug(opts.name ?? ""), NAME_MAX, "A channel name");
  if (type === "public" && !name) throw new ConvexError("Give the channel a name.");
  const purpose = cleanText(opts.purpose, PURPOSE_MAX, "A purpose");
  const named = [...new Set(opts.members)].filter((id) => id !== creator.id);
  if (named.length > MEMBERS_MAX) throw new ConvexError(`A channel opens with at most ${MEMBERS_MAX} members.`);
  if (type === "direct" && named.length === 0) throw new ConvexError("Name who the direct channel is with.");

  const members: Resolved[] = [];
  for (const id of named) {
    const member = await resolveMember(ctx, organizationId, ownerId, id, opts.receiving?.includes(id) ?? false);
    if (!member) {
      await recordDenied(ctx, organizationId, creator, "directory.denied", { targetId: id, reason: "open_channel" });
      return { ok: false, reason: `${id} cannot be added to a channel.` };
    }
    if (!members.some((m) => m.id === member.id)) members.push(member);
  }
  for (const member of members) if (member.kind === "agent") await requireRoomFor(ctx, member);
  if (opts.withMates) {
    // Whoever opens it brings theirs too.
    for (const member of [...(self.kind === "user" ? [self] : []), ...members]) {
      const mate = member.kind === "user" ? await comingMate(ctx, organizationId, member.userId) : null;
      if (mate && !members.some((m) => m.id === mate.id)) members.push(mate);
    }
  }

  const now = Date.now();
  const channelId = await ctx.db.insert("mateChannels", {
    organizationId,
    type,
    ...(name ? { name } : {}),
    ...(purpose ? { purpose } : {}),
    createdBy: creator.id,
    ...(opts.originConversationId ? { originConversationId: opts.originConversationId } : {}),
    chargeTo: userPrincipal(organizationId, ownerId),
    lastSeq: 0,
    createdAt: now,
  });
  await addMember(ctx, channelId, self, creator.kind === "user" ? POWER.OWNER : POWER.PARTICIPANT, creator, "create");
  for (const member of members) await addMember(ctx, channelId, member, POWER.PARTICIPANT, creator, "create");
  for (const member of [self, ...members]) {
    if (member.kind === "agent") await addOwnerObserver(ctx, channelId, organizationId, member.ownerId, creator);
  }
  const agents = members.filter((m) => m.kind === "agent").map((m) => m.id);
  return { ok: true, channelId, members: [self, ...members].map((m) => m.id), addressed: agents };
}

/**
 * The mate a person comes with when they are brought in "with their mate":
 * the one that takes their requests. Null when they have none, or it is in
 * as many channels as a mate may be (the person still comes in).
 */
async function comingMate(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<(Resolved & { kind: "agent" }) | null> {
  const mate = await receivingMate(ctx, organizationId, userId);
  if (!mate) return null;
  const id = agentPrincipal(organizationId, mate._id);
  if (await channelsFull(ctx, id)) return null;
  return { id, kind: "agent", mateId: mate._id, ownerId: mate.ownerId };
}

/** The caps on a mate opening channels: so many a day, so many open at once. */
async function requireAgentCaps(ctx: Ctx, agent: PrincipalId): Promise<void> {
  const today = await ctx.db
    .query("mateChannels")
    .withIndex("by_creator_time", (q) => q.eq("createdBy", agent).gte("createdAt", Date.now() - DAY_MS))
    .take(LIMITS.CHANNELS_CREATED_PER_AGENT_PER_DAY);
  if (today.length >= LIMITS.CHANNELS_CREATED_PER_AGENT_PER_DAY) {
    throw new ConvexError(
      `Rate limit: this mate has opened ${LIMITS.CHANNELS_CREATED_PER_AGENT_PER_DAY} channels in the last day, the most it may. Try again later.`,
    );
  }
  if (await channelsFull(ctx, agent)) {
    throw new ConvexError(
      `Limit: this mate is in ${LIMITS.OPEN_CHANNELS_PER_AGENT} channels, the most at once. Its owner can take it out of one first.`,
    );
  }
}

/** Whether a mate is already in as many channels as is allowed at once. */
async function channelsFull(ctx: Ctx, agent: PrincipalId): Promise<boolean> {
  const open = await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_principal", (q) => q.eq("principalId", agent))
    .take(LIMITS.OPEN_CHANNELS_PER_AGENT);
  return open.length >= LIMITS.OPEN_CHANNELS_PER_AGENT;
}

/** The open cap for a mate someone else brings in, by invite or by naming it in an open. */
async function requireRoomFor(ctx: Ctx, member: Resolved & { kind: "agent" }): Promise<void> {
  if (!(await channelsFull(ctx, member.id))) return;
  const name = (await ctx.db.get(member.mateId))?.name ?? "This mate";
  throw new ConvexError(
    `Limit: ${name} is in ${LIMITS.OPEN_CHANNELS_PER_AGENT} channels, the most at once. Its owner can take it out of one first.`,
  );
}

/**
 * Bring someone into a channel: users only, at participant power or
 * above, and the target passes the same reach check as an open. A mate's
 * owner comes in as an observer, and a mate comes in only while it is in
 * fewer than the open cap of channels. A refused target is audited.
 */
export async function inviteMember(
  ctx: MutationCtx,
  by: Principal,
  channelId: Id<"mateChannels">,
  principalId: PrincipalId,
  /** A person comes with the mate that takes their requests. */
  withMate = false,
): Promise<{ ok: true } | Refused> {
  const channel = await ctx.db.get(channelId);
  if (!channel || channel.deletedAt) throw new ConvexError(NOT_FOUND);
  const { power, userId } = await effectivePower(ctx, channel, by);
  const refusal = inviteRefusal({ kind: by.kind, power });
  if (refusal) throw new ConvexError(refusal);
  if (!userId || !(await isActiveMember(ctx, channel.organizationId, userId))) throw new ConvexError("Not authorized for this organization");
  const member = await resolveMember(ctx, channel.organizationId, userId, principalId);
  if (!member) {
    await recordDenied(ctx, channel.organizationId, by, "directory.denied", { targetId: principalId, reason: "invite" });
    return { ok: false, reason: `${principalId} cannot be invited.` };
  }
  if (await memberRow(ctx, channelId, member.id)) throw new ConvexError("Already in this channel.");
  if (member.kind === "agent") await requireRoomFor(ctx, member);
  await appendEvent(ctx, channelId, by, { type: "channel.invite", attrs: { targetId: member.id } });
  await addMember(ctx, channelId, member, POWER.PARTICIPANT, by, "invite");
  if (member.kind === "agent") await addOwnerObserver(ctx, channelId, channel.organizationId, member.ownerId, by);
  const mate = withMate && member.kind === "user" ? await comingMate(ctx, channel.organizationId, member.userId) : null;
  if (mate && !(await memberRow(ctx, channelId, mate.id))) {
    await appendEvent(ctx, channelId, by, { type: "channel.invite", attrs: { targetId: mate.id } });
    await addMember(ctx, channelId, mate, POWER.PARTICIPANT, by, "invite");
  }
  return { ok: true };
}

/**
 * Take someone out of a channel, or leave it. See removeRefusal for
 * who may: never an agent, and never an owner whose mate is still in.
 */
export async function removeMember(ctx: MutationCtx, by: Principal, channelId: Id<"mateChannels">, principalId: PrincipalId): Promise<void> {
  const channel = await ctx.db.get(channelId);
  if (!channel) throw new ConvexError(NOT_FOUND);
  const target = await memberRow(ctx, channelId, principalId);
  if (!target) throw new ConvexError("Not in this channel.");
  const { power, orgAdmin, userId } = await effectivePower(ctx, channel, by);
  if (by.kind === "user" && (!userId || !(await isActiveMember(ctx, channel.organizationId, userId)))) {
    throw new ConvexError("Not authorized for this organization");
  }
  const targetMate = target.kind === "agent" && target.mateId ? await ctx.db.get(target.mateId) : null;
  let ownsAgentHere = false;
  if (target.kind === "user" && target.userId) {
    for (const m of await membersOf(ctx, channelId)) {
      if (m.kind === "agent" && m.mateId && (await ctx.db.get(m.mateId))?.ownerId === target.userId) ownsAgentHere = true;
    }
  }
  const self = principalId === by.id;
  const refusal = removeRefusal(
    { kind: by.kind, power, orgAdmin, ownsTarget: !!userId && targetMate?.ownerId === userId },
    { power: target.power, ownsAgentHere, self },
  );
  if (refusal) throw new ConvexError(refusal);
  await ctx.db.delete(target._id);
  await appendEvent(ctx, channelId, by, { type: "channel.member", attrs: { targetId: principalId, reason: memberReason(self ? "leave" : "remove") } });
  // A mate taken out can no longer answer what it was asked here: those requests close now, and whoever asked is told.
  if (target.kind === "agent" && target.mateId) await closeForRemoved(ctx, channelId, target.mateId);
}

/**
 * A member's page of events from their join on: never below
 * historyFromSeq, never the whole history. A page is the oldest `limit`
 * events in the window, or with `newest` the latest `limit` of them (what a
 * chat view opens on), oldest first either way.
 */
export async function readEvents(
  ctx: Ctx,
  channelId: Id<"mateChannels">,
  reader: PrincipalId,
  opts: { after?: number; limit?: number; newest?: boolean },
): Promise<ChannelEvent[]> {
  const member = await memberRow(ctx, channelId, reader);
  if (!member) throw new ConvexError("You are not in this channel.");
  const { from, limit } = readWindow(member.historyFromSeq, opts);
  const window = ctx.db
    .query("mateChannelEvents")
    .withIndex("by_channel_seq", (q) => q.eq("channelId", channelId).gte("seq", from));
  const rows = opts.newest ? (await window.order("desc").take(limit)).reverse() : await window.take(limit);
  return rows.map(toEvent);
}

function toEvent(row: Doc<"mateChannelEvents">): ChannelEvent {
  return {
    _id: row._id,
    ...(row.channelId ? { channelId: row.channelId } : {}),
    seq: row.seq,
    type: row.type,
    senderId: row.senderId,
    senderKind: row.senderKind,
    ...(row.body !== undefined ? { body: row.body } : {}),
    ...(row.attrs ? { attrs: row.attrs } : {}),
    createdAt: row.createdAt,
  };
}

export async function channelMembers(ctx: Ctx, channelId: Id<"mateChannels">): Promise<Member[]> {
  return (await membersOf(ctx, channelId)).map((m) => ({
    principalId: m.principalId,
    kind: m.kind,
    power: m.power,
    joinedAt: m.joinedAt,
    historyFromSeq: m.historyFromSeq,
    muted: m.mutedAt !== undefined,
  }));
}

/** The room service as the plan's interface (wake is step 3's). */
export const rooms: Channels<MutationCtx, Ctx> = {
  create: createChannel,
  invite: inviteMember,
  remove: removeMember,
  append: appendMessage,
  read: readEvents,
  members: channelMembers,
};

// --- For people (signed in, active members) ---

async function signedIn(ctx: Ctx, organizationId: Id<"organizations">): Promise<{ user: Doc<"users">; principal: Principal }> {
  const user = await activeMember(ctx, organizationId);
  if (!user) throw new ConvexError("Not authorized for this organization");
  return { user, principal: { id: userPrincipal(organizationId, user._id), kind: "user" } };
}

/** The channel and the signed-in member of its org; a channel they cannot see is not found. */
async function signedInChannel(ctx: Ctx, channelId: Id<"mateChannels">) {
  const channel = await ctx.db.get(channelId);
  if (!channel || channel.deletedAt) throw new ConvexError(NOT_FOUND);
  const { user, principal } = await signedIn(ctx, channel.organizationId);
  const member = await memberRow(ctx, channelId, principal.id);
  if (!member && channel.type !== "public") throw new ConvexError(NOT_FOUND);
  return { channel, user, principal, member };
}

const channelType = v.union(v.literal("public"), v.literal("private"), v.literal("direct"));

export const create = mutation({
  args: {
    organizationId: v.id("organizations"),
    type: channelType,
    name: v.optional(v.string()),
    purpose: v.optional(v.string()),
    members: v.array(v.string()),
    withMates: v.optional(v.boolean()),
  },
  handler: async (ctx, { organizationId, type, name, purpose, members, withMates }) => {
    const { principal } = await signedIn(ctx, organizationId);
    return await createChannel(ctx, principal, { type, name, purpose, members, ...(withMates ? { withMates } : {}) });
  },
});

/**
 * The channels the signed-in person can see: every public one in the org,
 * and the ones they are in (their mates' among them, which they watch).
 * A direct channel lists who else is in it, as it has no name.
 */
export const list = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    const me = userPrincipal(organizationId, user._id);
    const mine = await ctx.db
      .query("mateChannelMembers")
      .withIndex("by_principal", (q) => q.eq("principalId", me))
      .take(LISTED_MAX);
    const membership = new Map(mine.map((m) => [m.channelId, m]));
    const publicOnes = await ctx.db
      .query("mateChannels")
      .withIndex("by_org_type", (q) => q.eq("organizationId", organizationId).eq("type", "public"))
      .take(LISTED_MAX);
    const channels = new Map(publicOnes.filter((c) => !c.deletedAt).map((c) => [c._id, c]));
    for (const m of mine) {
      if (channels.has(m.channelId)) continue;
      const channel = await ctx.db.get(m.channelId);
      if (channel && !channel.deletedAt) channels.set(channel._id, channel);
    }
    const orgAdmin = await isOrgAdmin(ctx, organizationId, user._id);
    const sorted = [...channels.values()].sort((a, b) => b.createdAt - a.createdAt);
    return await Promise.all(
      sorted.map(async (c) => {
        const m = membership.get(c._id);
        // A direct channel has no name: it is called after who else is in it.
        // A public one shows a few of its members' faces instead of an icon.
        const rows = c.type === "private" ? [] : await membersOf(ctx, c._id);
        const others =
          c.type === "direct"
            ? await Promise.all(rows.filter((row) => row.principalId !== me).slice(0, DIRECT_NAMED_MAX).map((row) => displayName(ctx, row)))
            : [];
        const faces =
          c.type === "public"
            ? await Promise.all(
                rows.slice(0, FACES_MAX).map(async (row) => ({ principalId: row.principalId, kind: row.kind, ...(await faceOf(ctx, row)) })),
              )
            : [];
        return {
          _id: c._id,
          type: c.type,
          name: c.name ?? null,
          purpose: c.purpose ?? null,
          createdBy: c.createdBy,
          lastSeq: c.lastSeq,
          createdAt: c.createdAt,
          member: m ? { power: m.power, muted: m.mutedAt !== undefined } : null,
          // Who may take anyone out of it, or delete it: its owner, its admins, an org admin.
          canManage: orgAdmin || (m?.power ?? 0) >= POWER_TO.REMOVE,
          others: others.filter(Boolean),
          faces,
        };
      }),
    );
  },
});

/** Join a public channel as a participant, reading from now on. */
export const join = mutation({
  args: { channelId: v.id("mateChannels") },
  handler: async (ctx, { channelId }) => {
    const { channel, user, principal, member } = await signedInChannel(ctx, channelId);
    if (member) return;
    if (channel.type !== "public") throw new ConvexError(NOT_FOUND);
    await addMember(ctx, channelId, { id: principal.id, kind: "user", userId: user._id }, POWER.PARTICIPANT, principal, "join");
  },
});

export const invite = mutation({
  args: { channelId: v.id("mateChannels"), principalId: v.string(), withMate: v.optional(v.boolean()) },
  handler: async (ctx, { channelId, principalId, withMate }) => {
    const { principal } = await signedInChannel(ctx, channelId);
    return await inviteMember(ctx, principal, channelId, principalId, withMate ?? false);
  },
});

export const remove = mutation({
  args: { channelId: v.id("mateChannels"), principalId: v.string() },
  handler: async (ctx, { channelId, principalId }) => {
    const { principal } = await signedInChannel(ctx, channelId);
    // A person taken out takes their mates with them, first: no mate stays
    // without its owner. Each removal is checked, and one refusal undoes all.
    const target = principalId === principal.id ? null : await memberRow(ctx, channelId, principalId);
    if (target?.kind === "user" && target.userId) {
      for (const m of await membersOf(ctx, channelId)) {
        if (m.kind === "agent" && m.mateId && (await ctx.db.get(m.mateId))?.ownerId === target.userId) {
          await removeMember(ctx, principal, channelId, m.principalId);
        }
      }
    }
    await removeMember(ctx, principal, channelId, principalId);
  },
});

/**
 * Delete a channel, for good: its owner, one of its admins, or an org
 * admin. Every request open in it closes, everyone is taken out, and
 * nobody can find or join it again. Its events stay as the audit log.
 */
export const destroy = mutation({
  args: { channelId: v.id("mateChannels") },
  handler: async (ctx, { channelId }) => {
    const { channel, principal } = await signedInChannel(ctx, channelId);
    const { power } = await effectivePower(ctx, channel, principal);
    if ((power ?? 0) < POWER_TO.REMOVE) throw new ConvexError("Only the channel's owner, or an admin, can delete it.");
    await appendEvent(ctx, channelId, principal, { type: "channel.policy", attrs: { reason: "deleted" } });
    await closeForDeleted(ctx, channelId, principal.id);
    for (const m of await membersOf(ctx, channelId)) await ctx.db.delete(m._id);
    await ctx.db.patch(channelId, { deletedAt: Date.now() });
  },
});

/**
 * Leave a channel. A person's mates in it leave with them, first: no mate
 * stays in a channel without its owner (Decisions), so leaving is never
 * blocked by one.
 */
export const leave = mutation({
  args: { channelId: v.id("mateChannels") },
  handler: async (ctx, { channelId }) => {
    const { user, principal } = await signedInChannel(ctx, channelId);
    for (const m of await membersOf(ctx, channelId)) {
      if (m.kind === "agent" && m.mateId && (await ctx.db.get(m.mateId))?.ownerId === user._id) {
        await removeMember(ctx, principal, channelId, m.principalId);
      }
    }
    await removeMember(ctx, principal, channelId, principal.id);
  },
});

/**
 * Post as the signed-in person. The router (requests.ts routeAppended)
 * decides what it starts: a request to each mate it mentions, an answer to
 * a request waiting on them, or a post for the feed.
 */
export const post = mutation({
  args: { channelId: v.id("mateChannels"), body: v.string() },
  handler: async (ctx, { channelId, body }) => {
    const { user, principal } = await signedInChannel(ctx, channelId);
    const appended = await appendMessage(ctx, channelId, principal, body);
    const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email || "";
    const { wakes } = await routeAppended(ctx, appended, body.trim(), name);
    return { ...appended, wakes };
  },
});

/**
 * A page of the channel for the signed-in member, oldest first after
 * `after`; with `newest`, the latest page instead, and `earlier` says
 * whether the member may read events before it.
 */
export const read = query({
  args: {
    channelId: v.id("mateChannels"),
    after: v.optional(v.number()),
    limit: v.optional(v.number()),
    newest: v.optional(v.boolean()),
  },
  handler: async (ctx, { channelId, after, limit, newest }) => {
    const { principal, member } = await signedInChannel(ctx, channelId);
    const events = await readEvents(ctx, channelId, principal.id, { after, limit, newest });
    const lastSeq = events.length ? events[events.length - 1].seq : (after ?? null);
    if (!newest) return { events, lastSeq };
    const { from } = readWindow(member?.historyFromSeq ?? 0, { after });
    return { events, lastSeq, earlier: events.length > 0 && events[0].seq > from };
  },
});

/**
 * Who is in a channel, with names and which of them is the reader: for its
 * members, and for anyone in the org when it is public.
 */
export const members = query({
  args: { channelId: v.id("mateChannels") },
  handler: async (ctx, { channelId }) => {
    const { principal, user } = await signedInChannel(ctx, channelId);
    const rows = await membersOf(ctx, channelId);
    return await Promise.all(
      rows.map(async (m) => ({
        principalId: m.principalId,
        kind: m.kind,
        ...(await faceOf(ctx, m)),
        // A mate is shown as whose it is: "Your mate", "John's mate".
        ...(m.kind === "agent" ? await mateOwnerFor(ctx, m, user._id) : {}),
        you: m.principalId === principal.id,
        power: m.power,
        joinedAt: m.joinedAt,
        muted: m.mutedAt !== undefined,
      })),
    );
  },
});

/**
 * The channels one of your mates is in, for "#" in its chat: what each is
 * called (a direct one with no name, by who else is in it) and its type.
 * For the mate's owner only.
 */
export const forMate = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return [];
    const principal = agentPrincipal(owned.mate.organizationId, mateId);
    const rows = await ctx.db
      .query("mateChannelMembers")
      .withIndex("by_principal", (q) => q.eq("principalId", principal))
      .take(LISTED_MAX);
    const out: { channelId: Id<"mateChannels">; title: string; type: ChannelType }[] = [];
    for (const row of rows) {
      const channel = await ctx.db.get(row.channelId);
      if (!channel || channel.organizationId !== owned.mate.organizationId) continue;
      out.push({ channelId: channel._id, title: await channelTitle(ctx, channel, principal), type: channel.type });
    }
    return out;
  },
});

/** A channel's name, or for one without a name, who else is in it as seen by `me`. */
async function channelTitle(ctx: Ctx, channel: Doc<"mateChannels">, me: PrincipalId): Promise<string> {
  if (channel.name) return channel.name;
  const others = (await membersOf(ctx, channel._id)).filter((m) => m.principalId !== me).slice(0, 4);
  return (await Promise.all(others.map((m) => displayName(ctx, m)))).filter(Boolean).join(", ") || "Direct channel";
}

/**
 * What a person's mates have carried to them from channels and not yet
 * had an answer to (tell_owner, `notifiedOwnerAt`): for the notification
 * bell. Each is the mate's latest unread channel.notify there, with its words,
 * so the person can read it and go to the channel; answering there, or
 * in the mate's own conversation, clears it.
 */
export const notifiesForOwner = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    const mates = await ctx.db
      .query("mates")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .take(LISTED_MAX);
    const out: {
      eventId: Id<"mateChannelEvents">;
      channelId: Id<"mateChannels">;
      channelTitle: string;
      channelType: ChannelType;
      mateId: Id<"mates">;
      mateName: string;
      // The mate's look, so the bell can show its face.
      mateColor?: string;
      mateTexture?: string;
      mateShape?: string;
      mateAvatar: MateAvatar | null;
      body: string;
      createdAt: number;
    }[] = [];
    for (const mate of mates) {
      const mateAvatar = await avatarOf(ctx, mate);
      const principal = agentPrincipal(organizationId, mate._id);
      const rows = await ctx.db
        .query("mateChannelMembers")
        .withIndex("by_principal", (q) => q.eq("principalId", principal))
        .take(LISTED_MAX);
      for (const row of rows) {
        if (row.notifiedOwnerAt === undefined || row.notifiedOwnerReadAt !== undefined) continue;
        const channel = await ctx.db.get(row.channelId);
        if (!channel || channel.organizationId !== organizationId) continue;
        const recent = await ctx.db
          .query("mateChannelEvents")
          .withIndex("by_sender_type_time", (q) => q.eq("senderId", principal).eq("type", "channel.notify").gte("createdAt", row.notifiedOwnerAt ?? 0))
          .order("desc")
          .take(20);
        const event = recent.find((e) => e.channelId === channel._id);
        if (!event) continue;
        out.push({
          eventId: event._id,
          channelId: channel._id,
          channelTitle: await channelTitle(ctx, channel, principal),
          channelType: channel.type,
          mateId: mate._id,
          mateName: mate.name,
          mateColor: mate.color,
          mateTexture: mate.texture,
          mateShape: shapeOf(mate),
          mateAvatar,
          body: event.body ?? "",
          createdAt: event.createdAt,
        });
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Opening a notice reads it without answering the owner's pending request. */
export const markNotifyRead = mutation({
  args: { eventId: v.id("mateChannelEvents"), mateId: v.id("mates") },
  handler: async (ctx, { eventId, mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Mate not found");
    const event = await ctx.db.get(eventId);
    if (!event || event.type !== "channel.notify" || !event.channelId ||
        event.senderId !== agentPrincipal(owned.mate.organizationId, mateId) ||
        event.organizationId !== owned.mate.organizationId) return;
    const member = await memberRow(ctx, event.channelId, event.senderId);
    if (!member || member.notifiedOwnerAt === undefined ||
        event.createdAt < member.notifiedOwnerAt || member.notifiedOwnerReadAt !== undefined) return;
    await ctx.db.patch(member._id, { notifiedOwnerReadAt: Date.now() });
  },
});

/**
 * The mates at work in a channel now: woken (mateChannelWakes) and not yet
 * answered, by a message, a report back, or a held post, since. `since` is
 * the wake's time, so the page can stop showing one that never answered
 * after LIMITS.WORKING_MS without waiting for this query to rerun.
 */
export const working = query({
  args: { channelId: v.id("mateChannels") },
  handler: async (ctx, { channelId }) => {
    await signedInChannel(ctx, channelId);
    const now = Date.now();
    const out: { principalId: string; since: number }[] = [];
    for (const m of await membersOf(ctx, channelId)) {
      const mateId = m.kind === "agent" ? m.mateId : undefined;
      if (!mateId) continue;
      const wake = await ctx.db
        .query("mateChannelWakes")
        .withIndex("by_channel_mate_time", (q) => q.eq("channelId", channelId).eq("mateId", mateId))
        .order("desc")
        .first();
      if (!wake || now - wake.createdAt > LIMITS.WORKING_MS) continue;
      const since = await ctx.db
        .query("mateChannelEvents")
        .withIndex("by_sender_time", (q) => q.eq("senderId", m.principalId).gte("createdAt", wake.createdAt))
        .take(20);
      const answered = since.some(
        (e) =>
          e.channelId === channelId &&
          // A request's move by its mate (asked its owner, waiting on another mate) ends the turn as a post does.
          (e.type === "channel.message" ||
            e.type === "channel.report" ||
            (e.type === "channel.request" && e.attrs?.state !== "working") ||
            (e.type === "channel.share" && e.attrs?.reason?.startsWith("output_check"))),
      );
      if (!answered) out.push({ principalId: m.principalId, since: wake.createdAt });
    }
    return out;
  },
});

/**
 * Whether a person may edit a channel's name and description (
 * settings need owner power, 100). Whoever opened it holds that, and so
 * does an org admin in any channel they can see; a channel one of your
 * mates opened is yours to edit too, as the mate acts for you.
 */
async function canEditChannel(ctx: Ctx, channel: Doc<"mateChannels">, by: Principal, userId: Id<"users">): Promise<boolean> {
  const { power } = await effectivePower(ctx, channel, by);
  if ((power ?? 0) >= POWER_TO.SETTINGS) return true;
  const opener = parsePrincipal(channel.createdBy);
  const mateId = opener?.kind === "agent" ? ctx.db.normalizeId("mates", opener.mateId) : null;
  const mate = mateId ? await ctx.db.get(mateId) : null;
  return mate?.ownerId === userId;
}

/**
 * Rename a channel or change what it is about (canEditChannel). A direct
 * channel may be given a name too, which it then goes by; clearing it
 * names the channel after its members again. Each change is a
 * channel.policy event, so every member sees it.
 */
export const update = mutation({
  args: { channelId: v.id("mateChannels"), name: v.optional(v.string()), purpose: v.optional(v.string()) },
  handler: async (ctx, { channelId, name, purpose }) => {
    const { channel, principal, user } = await signedInChannel(ctx, channelId);
    if (!(await canEditChannel(ctx, channel, principal, user._id))) {
      throw new ConvexError("Only whoever opened the channel, or an admin, can edit it.");
    }
    const patch: { name?: string; purpose?: string } = {};
    if (name !== undefined) {
      const cleaned = cleanText(channelSlug(name), NAME_MAX, "A channel name") ?? "";
      if (!cleaned && channel.type !== "direct") throw new ConvexError("Give the channel a name.");
      if (cleaned !== (channel.name ?? "")) patch.name = cleaned;
    }
    if (purpose !== undefined) {
      const cleaned = cleanText(purpose, PURPOSE_MAX, "A purpose") ?? "";
      if (cleaned !== (channel.purpose ?? "")) patch.purpose = cleaned;
    }
    if (patch.name !== undefined || patch.purpose !== undefined) {
      // An emptied purpose is removed, not kept as "".
      await ctx.db.patch(channelId, {
        ...(patch.name !== undefined ? { name: patch.name || undefined } : {}),
        ...(patch.purpose !== undefined ? { purpose: patch.purpose || undefined } : {}),
      });
    }
    if (patch.name !== undefined) {
      await appendEvent(ctx, channelId, principal, { type: "channel.policy", ...(patch.name ? { body: patch.name } : {}), attrs: { reason: "renamed" } });
    }
    if (patch.purpose !== undefined) {
      await appendEvent(ctx, channelId, principal, { type: "channel.policy", attrs: { reason: "described" } });
    }
  },
});

/**
 * Mute a channel, or unmute it: no notifications, still a member. This is
 * the only way an owner watching their mate quiets its channel; they can
 * neither leave nor hide it while the mate is in.
 */
export const setMuted = mutation({
  args: { channelId: v.id("mateChannels"), muted: v.boolean() },
  handler: async (ctx, { channelId, muted }) => {
    const { member } = await signedInChannel(ctx, channelId);
    if (!member) throw new ConvexError("You are not in this channel.");
    await ctx.db.patch(member._id, { mutedAt: muted ? Date.now() : undefined });
  },
});

// --- For a mate, from Flue (server secret) ---

/**
 * A mate opens a channel (step 3's open_channel): private or direct, named
 * members only, the mate's owner and every other mate's owner watching,
 * and the owner paying. `originConversationId` is the 1:1 conversation
 * that asked, so a result can be reported back. A refusal for an
 * unreachable member is returned (and audited), not thrown.
 */
export const createForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    type: v.union(v.literal("private"), v.literal("direct")),
    name: v.optional(v.string()),
    purpose: v.string(),
    members: v.array(v.string()),
    originConversationId: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, type, name, purpose, members, originConversationId }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("This mate cannot open channels.");
    const creator: Principal = { id: agentPrincipal(mate.organizationId, mate._id), kind: "agent" };
    return await createChannel(ctx, creator, { type, name, purpose, members, originConversationId });
  },
});
