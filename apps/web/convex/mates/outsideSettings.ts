import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { authenticatedUser, requireActiveMember } from "../lib/auth";
import { encryptSecret } from "../lib/keycrypto";
import { OUTSIDE_KINDS, outsideKind, signsIn, wakeUrlOf, type OutsideKind } from "../lib/outsideKinds";
import { liveSubscriptionsOf } from "./dotSubscriptions";
import { isActiveMember } from "./index";
import { connectAgentFor, mintToken, removeAgentFor, setAgentEnabledFor, titleOf } from "./outsideAgents";
import { PRODUCT_NAME } from "../lib/product";

// Settings > Agents: a person's own agents, and nobody else's, an
// admin's included. Who is asking comes from their session. The agent's
// token leaves here twice at most, in the answer to `connect` and to
// `newToken`; the key that wakes the bot is sealed and never comes back.

const RECENT_TASKS = 5;
const AGENTS_MAX = 50;
const KEY_MAX = 2000;
/** Tasks one count reads: a task holds up to 24,000 characters, and one query may read 16 MB. */
const COUNT_MAX = 400;

/** An agent's page offers the key alone or as a whole header; either may be pasted. */
function keyOf(pasted: string): string {
  return pasted.trim().replace(/^(authorization\s*:\s*)?bearer(\s+|$)/i, "");
}

/** The signed-in person's own agent, while they are an active member of its organization. */
async function ownAgent(ctx: MutationCtx, agentId: Id<"mateOutsideAgents">): Promise<Doc<"mateOutsideAgents">> {
  const agent = await ctx.db.get(agentId);
  if (!agent) throw new ConvexError("This agent is gone.");
  const { user } = await requireActiveMember(ctx, agent.organizationId);
  if (agent.ownerId !== user._id) throw new ConvexError("This agent is gone.");
  return agent;
}

export const list = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await authenticatedUser(ctx);
    // Nothing, not an error, for someone who just left with the page open.
    if (!(await isActiveMember(ctx, organizationId, user._id))) return [];
    const agents = await ctx.db
      .query("mateOutsideAgents")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .order("desc")
      .take(AGENTS_MAX);
    const watching = agents.some((agent) => signsIn(agent.kind)) && (await liveSubscriptionsOf(ctx, user._id)).length > 0;
    return await Promise.all(
      agents.map(async (agent) => {
        const tasks = await ctx.db
          .query("mateOutsideTasks")
          .withIndex("by_agent_time", (q) => q.eq("agentId", agent._id))
          .order("desc")
          .take(RECENT_TASKS);
        return {
          agentId: agent._id,
          name: agent.name,
          kind: agent.kind,
          enabled: agent.enabled,
          autoSend: agent.autoSend === true,
          lastSeenAt: agent.lastSeenAt,
          hasWebhook: Boolean(agent.webhookUrl && agent.webhookKeySealed),
          // Whether tasks reach it, for a kind that asks to be called.
          watching: signsIn(agent.kind) && watching,
          tasks: tasks.map((task) => ({ taskId: task._id, title: titleOf(task.brief), state: task.state, createdAt: task.createdAt, reason: task.reason })),
        };
      }),
    );
  },
});

/** How many tasks each of the person's connected agents was sent since a moment, for the Mac app's usage counter. Counts up to COUNT_MAX in all. */
export const sentSince = query({
  args: { organizationId: v.id("organizations"), since: v.number() },
  handler: async (ctx, { organizationId, since }): Promise<{ agentId: Id<"mateOutsideAgents">; kind: OutsideKind; tasks: number }[]> => {
    const user = await authenticatedUser(ctx);
    if (!(await isActiveMember(ctx, organizationId, user._id))) return [];
    const agents = await ctx.db
      .query("mateOutsideAgents")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .take(AGENTS_MAX);
    const sent = [];
    let left = COUNT_MAX;
    for (const { _id, kind } of agents) {
      const tasks = left
        ? await ctx.db
            .query("mateOutsideTasks")
            .withIndex("by_agent_time", (q) => q.eq("agentId", _id).gte("createdAt", since))
            .take(left)
        : [];
      left -= tasks.length;
      sent.push({ agentId: _id, kind, tasks: tasks.length });
    }
    return sent;
  },
});

/** A kind woken at a webhook needs the address and the key that wake it; for another both are ignored. One that signs in gets no token. */
export const connect = mutation({
  args: { organizationId: v.id("organizations"), kind: outsideKind, name: v.string(), webhookUrl: v.optional(v.string()), webhookKey: v.optional(v.string()) },
  handler: async (ctx, { organizationId, kind, name, webhookUrl, webhookKey }): Promise<{ agentId: Id<"mateOutsideAgents">; token?: string }> => {
    const { user } = await requireActiveMember(ctx, organizationId);
    const { wake } = OUTSIDE_KINDS[kind];
    let webhook: { webhookUrl: string; webhookKeySealed: string } | undefined;
    if (wake?.by === "webhook") {
      const url = wakeUrlOf(kind, webhookUrl ?? "");
      if (!url) throw new ConvexError(wake.wrongAddress);
      const key = keyOf(webhookKey ?? "");
      if (!key || key.length > KEY_MAX || /\s/.test(key)) throw new ConvexError(wake.wrongKey);
      webhook = { webhookUrl: url, webhookKeySealed: await encryptSecret(key) };
    }
    const mine = await ctx.db
      .query("mateOutsideAgents")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .take(AGENTS_MAX);
    if (mine.length === AGENTS_MAX) throw new ConvexError(`You can connect up to ${AGENTS_MAX} agents.`);
    // It signs in as this person, so nothing could tell two apart.
    if (signsIn(kind) && mine.some((agent) => agent.kind === kind)) throw new ConvexError(`You already connected ${OUTSIDE_KINDS[kind].defaultName}.`);
    // A mate finds an agent by its name, so no two may share one.
    const same = mine.find((agent) => agent.name.toLowerCase() === name.trim().toLowerCase());
    if (same) throw new ConvexError(`You already have an agent called ${same.name}. Choose another name.`);
    const connected = await connectAgentFor(ctx, { organizationId, ownerId: user._id, kind, name });
    if (webhook) await ctx.db.patch(connected.agentId, webhook);
    return connected;
  },
});

export const setEnabled = mutation({
  args: { agentId: v.id("mateOutsideAgents"), enabled: v.boolean() },
  handler: async (ctx, { agentId, enabled }): Promise<void> => {
    await ownAgent(ctx, agentId);
    await setAgentEnabledFor(ctx, agentId, enabled);
  },
});

/** Whether tasks go to this agent without asking its owner first ("Always allow", and how it is undone). */
export const setAutoSend = mutation({
  args: { agentId: v.id("mateOutsideAgents"), on: v.boolean() },
  handler: async (ctx, { agentId, on }): Promise<void> => {
    await ownAgent(ctx, agentId);
    await ctx.db.patch(agentId, { autoSend: on });
  },
});

export const remove = mutation({
  args: { agentId: v.id("mateOutsideAgents") },
  handler: async (ctx, { agentId }): Promise<void> => {
    await ownAgent(ctx, agentId);
    await removeAgentFor(ctx, agentId);
  },
});

/** A new token in place of the old one, which stops at once. */
export const newToken = mutation({
  args: { agentId: v.id("mateOutsideAgents") },
  handler: async (ctx, { agentId }): Promise<{ token: string; seenBefore?: number }> => {
    const agent = await ownAgent(ctx, agentId);
    if (signsIn(agent.kind)) throw new ConvexError(`${OUTSIDE_KINDS[agent.kind].defaultName} signs in with your ${PRODUCT_NAME} account, so it has no code.`);
    const { token, tokenHash } = await mintToken();
    await ctx.db.patch(agentId, { tokenHash });
    return { token, ...(agent.lastSeenAt !== undefined ? { seenBefore: agent.lastSeenAt } : {}) };
  },
});
