import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { LIMITS, agentPrincipal, canonicalScope, mostRestrictive, parsePrincipal, userPrincipal, type Level, type Scope } from "../lib/mateChannels";
import { resolve, scopeValidator } from "../lib/matePolicy";
import { cleanText, type Principal } from "../lib/mateRooms";
import { mateImage, preview, pushToUser } from "./push";
import { activeMember, isActiveMember } from "./index";
import { appendEvent } from "./channels";
import { channelAudience, channelMember } from "./channelAudience";
import { channelConversationId, scheduleWake } from "./channelWake";
import { onOutsideAnswer } from "./outsideRing";
import { levelForMate, policyRowsFor } from "./policy";
import type { Ability } from "../lib/mateAbilities";
import { resolveAbilityFor } from "./channelData";
import { PRODUCT_NAME } from "../lib/product";

// Owner approval: a request is a row, and an
// approval is that row approved, for one mate, channel, requester and
// scope, until it expires. A tool reads the row on every call, so a model
// saying "John approved" gets nothing without one. No call waits on the
// owner: the request returns pending, the turn ends, and the owner's
// decision (or the expiry) wakes the mate in the channel to try again.

type Ctx = QueryCtx | MutationCtx;
type Request = Doc<"mateApprovalRequests">;
/** A request made in a channel: every one but a task to an outside agent (mates/outsideRing.ts). */
type ChannelRequest = Request & { channelId: Id<"mateChannels"> };
const inChannel = (row: Request): row is ChannelRequest => row.channelId !== undefined;
export type ApprovalLevel = "summary" | "full";

const DETAIL_MAX = 500;
// Requests one channel and requester hold; far more than a conversation makes.
const REQUESTS_READ_MAX = 200;

const approvalLevel = v.union(v.literal("summary"), v.literal("full"));


async function requestsFor(ctx: Ctx, channelId: Id<"mateChannels">, requesterId: string): Promise<Request[]> {
  return await ctx.db
    .query("mateApprovalRequests")
    .withIndex("by_channel_requester", (q) => q.eq("channelId", channelId).eq("requesterId", requesterId))
    .take(REQUESTS_READ_MAX);
}

/**
 * The grant a mate holds for a requester in a channel and scope: approved
 * and not expired, the more generous one if there are two. A grant in one
 * channel, for one requester, or for another mate is never this one. One
 * asked for an ability lifts that ability only: asked with an ability, a
 * grant for another is not this one; asked without (the level in force for
 * a post), any grant in the scope counts.
 */
export async function activeGrant(
  ctx: Ctx,
  key: { mateId: Id<"mates">; channelId: Id<"mateChannels">; requesterId: string; scope: Scope; ability?: string },
  now = Date.now(),
): Promise<Request | null> {
  const grants = (await requestsFor(ctx, key.channelId, key.requesterId)).filter(
    (row) =>
      row.mateId === key.mateId &&
      canonicalScope(row.scope) === canonicalScope(key.scope) &&
      row.status === "approved" &&
      row.expiresAt > now &&
      (key.ability === undefined || row.ability === undefined || row.ability === key.ability),
  );
  return grants.find((row) => row.level === "full") ?? grants[0] ?? null;
}

/**
 * What a mate may share with a requester now: its policy level (levelForMate),
 * raised by a grant the owner gave. At `ask_owner` a grant is the only way
 * to data, and without one the answer stays `ask_owner`; at free/busy or
 * summary a grant for more lifts it. Either way the org's floor caps the
 * grant, as it caps the owner's own choice. `none` stays `none`.
 */
export async function grantedLevel(
  ctx: Ctx,
  mate: Doc<"mates">,
  key: { channelId: Id<"mateChannels">; requesterId: string; scope: Scope; audience: "owner" | "org_member"; ability?: string },
): Promise<Level> {
  const policy = await levelForMate(ctx, mate, key.scope, key.audience);
  if (policy === "none" || policy === "full") return policy;
  const grant = await activeGrant(ctx, { mateId: mate._id, ...key });
  if (!grant) return policy;
  const rows = await policyRowsFor(ctx, mate.organizationId, mate.ownerId);
  const { floor } = resolve({ rows, ownerId: mate.ownerId, mateId: mate._id, scope: key.scope, audience: key.audience });
  const granted = floor === null ? grant.level : mostRestrictive(floor, grant.level);
  if (policy === "ask_owner") return granted;
  // A grant only ever adds: the more permissive of the policy and the grant.
  return mostRestrictive(policy, granted) === policy ? granted : policy;
}

/**
 * Ask the owner: one pending row per mate, channel, requester, scope
 * and level, so asking twice returns the first request. `anyLevel` takes
 * a pending request for any level as this one (the data tool asking on its
 * own, which has no level of its own in mind). Writes the request's
 * channel.approval event and schedules its expiry.
 */
export async function openRequest(
  ctx: MutationCtx,
  input: {
    mate: Doc<"mates">;
    channelId: Id<"mateChannels">;
    requesterId: string;
    scope: Scope;
    level: ApprovalLevel;
    detail: string;
    anyLevel?: boolean;
    /** The ability asked for, and the names of its arguments (use_ability's request). */
    ability?: string;
    argKeys?: string[];
  },
): Promise<Id<"mateApprovalRequests">> {
  const { mate, channelId, requesterId, scope, level } = input;
  const now = Date.now();
  const pending = (await requestsFor(ctx, channelId, requesterId)).find(
    (row) =>
      row.mateId === mate._id &&
      canonicalScope(row.scope) === canonicalScope(scope) &&
      row.status === "pending" &&
      row.expiresAt > now &&
      (input.anyLevel || row.level === level) &&
      (input.ability === undefined || row.ability === undefined || row.ability === input.ability),
  );
  if (pending) return pending._id;
  const detail = cleanText(input.detail, DETAIL_MAX, "The detail") ?? `${scope} at ${level}`;
  const approvalId = await ctx.db.insert("mateApprovalRequests", {
    organizationId: mate.organizationId,
    channelId,
    mateId: mate._id,
    ownerId: mate.ownerId,
    requesterId,
    scope: canonicalScope(scope),
    level,
    detail,
    ...(input.ability ? { ability: input.ability, argKeys: input.argKeys ?? [] } : {}),
    status: "pending",
    createdAt: now,
    expiresAt: now + LIMITS.APPROVAL_TTL_MS,
  });
  await appendEvent(ctx, channelId, agentOf(mate), {
    type: "channel.approval",
    body: detail,
    attrs: { scope: canonicalScope(scope), level, targetId: requesterId, reason: "requested" },
  });
  await ctx.scheduler.runAfter(LIMITS.APPROVAL_TTL_MS, internal.mates.approvals.expire, { approvalId });
  // The mate is waiting on its owner: always worth a push (mates/push.ts).
  await pushToUser(ctx, mate.ownerId, {
    title: mate.name,
    body: `Needs your approval: ${preview(detail)}`,
    plain: "Needs your approval.",
    opens: { accountId: mate.organizationId, channelId },
    from: { sender: mate._id, image: await mateImage(ctx, mate) },
  });
  return approvalId;
}

function agentOf(mate: Doc<"mates">): Principal {
  return { id: agentPrincipal(mate.organizationId, mate._id), kind: "agent" };
}

/**
 * The mate a server-secret caller names, checked against the channel:
 * same org, an active owner, and the mate a member now. Throws otherwise.
 */
export async function memberMate(
  ctx: Ctx,
  mateId: Id<"mates">,
  channelId: Id<"mateChannels">,
): Promise<{ mate: Doc<"mates">; channel: Doc<"mateChannels"> }> {
  const mate = await ctx.db.get(mateId);
  const channel = await ctx.db.get(channelId);
  if (!mate || !channel || channel.organizationId !== mate.organizationId) throw new ConvexError("Channel not found");
  if (!(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) throw new ConvexError("This mate's owner is no longer in the organization.");
  if (!(await channelMember(ctx, channelId, agentPrincipal(mate.organizationId, mate._id)))) {
    throw new ConvexError("This mate is not in this channel.");
  }
  return { mate, channel };
}

/** A requester is a principal of the mate's own org: who the room service says asked. */
export function requireRequester(mate: Doc<"mates">, requesterId: string): void {
  const parsed = parsePrincipal(requesterId);
  if (!parsed || parsed.organizationId !== mate.organizationId) throw new ConvexError("Unknown requester");
}

/**
 * Wake the mate in the channel with what became of its request: the
 * owner's answer, or the expiry. A mate no longer in the channel is not
 * woken. The audience is worked out now, and an owner's decision is a
 * human action, so it starts a turn budget of its own at hop 0.
 */
async function wakeOnAnswer(ctx: MutationCtx, row: ChannelRequest, outcome: "approved" | "denied" | "expired", eventId: Id<"mateChannelEvents">): Promise<void> {
  const mate = await ctx.db.get(row.mateId);
  const channel = await ctx.db.get(row.channelId);
  if (!mate || !channel) return;
  if (!(await channelMember(ctx, row.channelId, agentPrincipal(mate.organizationId, mate._id)))) return;
  const again = row.ability ? `use_ability with ${row.ability}` : "use_ability";
  const body =
    outcome === "approved"
      ? `Your owner approved sharing ${row.scope} at ${row.level} with the requester. Call ${again} again to share it.`
      : outcome === "denied"
        ? `Your owner declined to share ${row.scope} at ${row.level} with the requester. Tell the channel you could not share it.`
        : `Your owner did not answer the request to share ${row.scope} at ${row.level} within a day, so it expired. Post that you could not get approval.`;
  await scheduleWake(ctx, {
    mateId: mate._id,
    conversationId: channelConversationId(row.channelId, mate._id),
    signal: {
      type: "channel.approval",
      body,
      attributes: {
        approvalId: row._id,
        decision: outcome,
        scope: row.scope,
        level: row.level,
        requesterId: row.requesterId,
        ...(row.ability ? { ability: row.ability } : {}),
      },
      idempotencyKey: `approval:${row._id}:${outcome}`,
    },
    channel: {
      channelId: row.channelId,
      requesterId: row.requesterId,
      audience: await channelAudience(ctx, row.channelId, mate.ownerId),
      chargeTo: channel.chargeTo,
      ...(channel.originConversationId ? { originConversationId: channel.originConversationId } : {}),
      budgetEventId: eventId,
      hop: 0,
    },
  });
}

// --- For a mate, from Flue (server secret) ---

/**
 * request_owner_approval (step 5): the mate asks its owner to share more
 * than its policy lets it, with what it would share in `detail`. Returns
 * pending at once; the turn ends, and the owner's answer wakes the mate.
 * A level the org's floor rules out is refused here rather than asked for.
 */
export const requestForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    channelId: v.id("mateChannels"),
    requesterId: v.string(),
    /** The scope (a plugin) to ask about, when no ability is named; with one, the ability's. */
    scope: v.optional(scopeValidator),
    level: approvalLevel,
    detail: v.string(),
    ability: v.optional(v.string()),
    argKeys: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { secret, mateId, channelId, requesterId, scope: asked, level, detail, ability, argKeys }): Promise<{ status: "pending"; approvalId: Id<"mateApprovalRequests"> }> => {
    requireServerSecret(secret);
    const { mate } = await memberMate(ctx, mateId, channelId);
    requireRequester(mate, requesterId);
    let scope = asked === undefined ? undefined : canonicalScope(asked);
    if (ability !== undefined) {
      const known: Ability | null = await resolveAbilityFor(ctx, mate, ability);
      if (!known) throw new ConvexError(`No ability "${ability}". list_abilities names them.`);
      if (scope !== undefined && canonicalScope(known.scope) !== scope) throw new ConvexError(`${ability} is a ${known.scope} ability; ask for scope "${known.scope}".`);
      scope = known.scope;
    }
    if (scope === undefined) throw new ConvexError("Name the ability to ask about.");
    const audience = await channelAudience(ctx, channelId, mate.ownerId);
    const rows = await policyRowsFor(ctx, mate.organizationId, mate.ownerId);
    const { floor } = resolve({ rows, ownerId: mate.ownerId, mateId: mate._id, scope, audience });
    if (floor !== null && mostRestrictive(floor, level) !== level) {
      throw new ConvexError(`Your organization does not allow sharing ${scope} at ${level} here, so there is nothing to ask your owner.`);
    }
    const approvalId = await openRequest(ctx, { mate, channelId, requesterId, scope, level, detail, ...(ability ? { ability, argKeys: argKeys ?? [] } : {}) });
    return { status: "pending", approvalId };
  },
});

// --- For the owner (signed in) ---

async function principalName(ctx: Ctx, principalId: string): Promise<string> {
  const parsed = parsePrincipal(principalId);
  if (!parsed) return principalId;
  const userName = async (userId: Id<"users">) => {
    const id = ctx.db.normalizeId("users", userId);
    const user = id ? await ctx.db.get(id) : null;
    return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "Someone";
  };
  if (parsed.kind === "user") return await userName(parsed.userId);
  const mateId = ctx.db.normalizeId("mates", parsed.mateId);
  const mate = mateId ? await ctx.db.get(mateId) : null;
  if (!mate) return "A mate";
  return `${mate.name}, ${await userName(mate.ownerId)}'s mate`;
}

/** A person's open requests in an org, newest first: the approvals panel and the MCP server (docs/mcp-server.md). */
export async function pendingRequestsFor(ctx: Ctx, user: Doc<"users">, organizationId: Id<"organizations">) {
  const now = Date.now();
  const rows = await ctx.db
    .query("mateApprovalRequests")
    .withIndex("by_owner_status", (q) => q.eq("ownerId", user._id).eq("status", "pending"))
    .take(REQUESTS_READ_MAX);
  const open = rows.filter((row) => row.organizationId === organizationId && row.expiresAt > now).sort((a, b) => b.createdAt - a.createdAt);
  return await Promise.all(
    open.map(async (row) => {
      const channel = row.channelId ? await ctx.db.get(row.channelId) : null;
      const mate = await ctx.db.get(row.mateId);
      const outsideAgent = row.outsideAgentId ? await ctx.db.get(row.outsideAgentId) : null;
      return {
        approvalId: row._id,
        channelId: row.channelId ?? null,
        // The agent a task would go to; `detail` is then all of what is sent.
        outsideAgent: row.outsideAgentId ? (outsideAgent?.name ?? "a removed agent") : null,
        outsideAgentKind: outsideAgent?.kind ?? null,
        outsideAgentAutoSend: outsideAgent?.autoSend === true,
        channelName: channel?.name ?? null,
        channelType: channel?.type ?? null,
        mateId: row.mateId,
        mateName: mate?.name ?? "",
        requesterId: row.requesterId,
        requesterName: await principalName(ctx, row.requesterId),
        scope: row.scope,
        level: row.level,
        detail: row.detail,
        ability: row.ability ?? null,
        argKeys: row.argKeys ?? [],
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      };
    }),
  );
}

/** The signed-in person's open requests in an org, newest first: for the approvals panel. */
export const pendingForOwner = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    return await pendingRequestsFor(ctx, user, organizationId);
  },
});

/**
 * The owner answers a request: only them, only while it is pending and
 * unexpired. An approval is a grant for a day from now. The answer is a
 * channel.approval event, and the mate is woken in the channel with it.
 */
export async function decideAs(
  ctx: MutationCtx,
  user: Doc<"users">,
  approvalId: Id<"mateApprovalRequests">,
  decision: "approved" | "denied",
): Promise<void> {
  const row = await ctx.db.get(approvalId);
  if (!row) throw new ConvexError("Request not found");
  if (user._id !== row.ownerId || !(await isActiveMember(ctx, row.organizationId, user._id))) {
    throw new ConvexError("Only the mate's owner can answer this request.");
  }
  const now = Date.now();
  if (row.status !== "pending") throw new ConvexError(`This request was already ${row.status}.`);
  if (row.expiresAt <= now) throw new ConvexError("This request has expired.");
  await ctx.db.patch(approvalId, {
    status: decision,
    decidedAt: now,
    ...(decision === "approved" ? { expiresAt: now + LIMITS.APPROVAL_TTL_MS } : {}),
  });
  if (!inChannel(row)) return await onOutsideAnswer(ctx, row, decision);
  const { eventId } = await appendEvent(
    ctx,
    row.channelId,
    { id: userPrincipal(row.organizationId, user._id), kind: "user" },
    { type: "channel.approval", attrs: { scope: row.scope, level: row.level, targetId: row.requesterId, reason: decision } },
  );
  await wakeOnAnswer(ctx, row, decision, eventId);
}

/** `always`: approve this task, and send the later ones to the same outside agent without asking. */
export const decide = mutation({
  args: { approvalId: v.id("mateApprovalRequests"), decision: v.union(v.literal("approved"), v.literal("denied")), always: v.optional(v.literal(true)) },
  handler: async (ctx, { approvalId, decision, always }) => {
    const row = await ctx.db.get(approvalId);
    if (!row) throw new ConvexError("Request not found");
    const user = await activeMember(ctx, row.organizationId);
    if (!user) throw new ConvexError("Only the mate's owner can answer this request.");
    if (always && (decision !== "approved" || !row.outsideAgentId)) throw new ConvexError(`Only a task to an agent outside ${PRODUCT_NAME} can always be allowed.`);
    await decideAs(ctx, user, approvalId, decision);
    if (always && row.outsideAgentId) await ctx.db.patch(row.outsideAgentId, { autoSend: true });
  },
});

/** A request nobody answered in time (scheduled when it was written): expired, audited, and the mate woken. */
export const expire = internalMutation({
  args: { approvalId: v.id("mateApprovalRequests") },
  handler: async (ctx, { approvalId }) => {
    const row = await ctx.db.get(approvalId);
    if (!row || row.status !== "pending") return;
    await ctx.db.patch(approvalId, { status: "expired" });
    if (!inChannel(row)) return await onOutsideAnswer(ctx, row, "expired");
    const mate = await ctx.db.get(row.mateId);
    if (!mate) return;
    const { eventId } = await appendEvent(ctx, row.channelId, agentOf(mate), {
      type: "channel.approval",
      attrs: { scope: row.scope, level: row.level, targetId: row.requesterId, reason: "expired" },
    });
    await wakeOnAnswer(ctx, row, "expired", eventId);
  },
});
