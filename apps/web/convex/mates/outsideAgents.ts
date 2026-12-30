import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { canMove, isOpen } from "../lib/mateRequests";
import { OUTSIDE_KINDS, outsideKind, signsIn, type OutsideKind } from "../lib/outsideKinds";
import { walletStanding } from "../billing/credits";
import { randomToken, sha256Hex } from "../microApps/access";
import { outsideMoved } from "./boardWork";
import { scheduleWake } from "./channelWake";
import { activeMember, isActiveMember } from "./index";

// Outside agents (docs/mcp-server.md, "Outside agents"): a mate hands a
// task to an agent that is not Casuro's, such as Grok Bot or Muse, and is
// woken in its 1:1 with the result. The agent's own token reaches the three
// functions the /mcp/agents route calls and nothing else; dots sign in as
// their owner instead (mates/dots.ts). A task is moved
// only here, along a request's states (lib/mateRequests.ts).

export const OUTSIDE_LIMITS = {
  NAME_MAX: 80,
  BRIEF_MAX: 8000,
  RESULT_MAX: 16000,
} as const;

const SWEEP_BATCH = 100;
const TITLE_MAX = 120;
const OPEN_READ_MAX = 100;
/** Tasks already waiting that an agent is told of when it starts to watch. */
const WAITING_RUNG_MAX = 20;

type Agent = Doc<"mateOutsideAgents">;
export type Task = Doc<"mateOutsideTasks">;

export type OutsideRefusal = "unknown_token" | "not_found" | "taken" | "wrong_claim" | "closed" | "too_long";
export type Refused<R extends string = OutsideRefusal> = { ok: false; reason: R };
export type TaskView = { taskId: Id<"mateOutsideTasks">; brief: string; state: Task["state"]; createdAt: number; dueAt?: number };

const refuse = <R extends string>(reason: R): Refused<R> => ({ ok: false, reason });

/** The first line of a text, cut: what a task is called. */
export function titleOf(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 3).trimEnd()}...` : line;
}

// ---- agents ---------------------------------------------------------------------

/** A new bearer token and the hash that is all we keep of it. */
export async function mintToken(): Promise<{ token: string; tokenHash: string }> {
  const token = `coa_${randomToken()}`;
  return { token, tokenHash: await sha256Hex(token) };
}

/** Whether this person is here and an active member: what every use of their agents needs. */
export async function ownerStands(ctx: MutationCtx, organizationId: Id<"organizations">, ownerId: Id<"users">): Promise<boolean> {
  const owner = await ctx.db.get(ownerId);
  return !!owner && owner.deletedAt === undefined && (await isActiveMember(ctx, organizationId, ownerId));
}

/** Connect an outside agent. The token is in this answer only: show it once. A kind that signs in has none. */
export async function connectAgentFor(
  ctx: MutationCtx,
  a: { organizationId: Id<"organizations">; ownerId: Id<"users">; kind: OutsideKind; name: string },
): Promise<{ agentId: Id<"mateOutsideAgents">; token?: string }> {
  const name = a.name.trim();
  if (!name || name.length > OUTSIDE_LIMITS.NAME_MAX) throw new ConvexError(`Give it a name of up to ${OUTSIDE_LIMITS.NAME_MAX} characters.`);
  if (!(await ownerStands(ctx, a.organizationId, a.ownerId))) throw new ConvexError("Not authorized");
  const minted = signsIn(a.kind) ? undefined : await mintToken();
  const agentId = await ctx.db.insert("mateOutsideAgents", {
    organizationId: a.organizationId,
    ownerId: a.ownerId,
    name,
    kind: a.kind,
    ...(minted ? { tokenHash: minted.tokenHash } : {}),
    enabled: true,
    createdAt: Date.now(),
  });
  return { agentId, ...(minted ? { token: minted.token } : {}) };
}

/** Turn an agent on or off. Off, its token opens nothing. Dots turned on again is told of the tasks that wait. The caller checks whose agent it is. */
export async function setAgentEnabledFor(ctx: MutationCtx, agentId: Id<"mateOutsideAgents">, enabled: boolean): Promise<void> {
  const agent = await ctx.db.get(agentId);
  if (!agent) return;
  const turnedOn = enabled && !agent.enabled;
  await ctx.db.patch(agentId, { enabled });
  if (turnedOn && signsIn(agent.kind)) await ringWaiting(ctx, [agent]);
}

/** Ring these agents for the tasks nobody has taken, up to WAITING_RUNG_MAX. In a round of its own: an event id already used may be dropped as a repeat. */
export async function ringWaiting(ctx: MutationCtx, agents: Agent[]): Promise<void> {
  const round = Date.now();
  let left = WAITING_RUNG_MAX;
  for (const agent of agents) {
    if (!left) break;
    const waiting = await ctx.db
      .query("mateOutsideTasks")
      .withIndex("by_agent_state", (q) => q.eq("agentId", agent._id).eq("state", "submitted"))
      .take(left);
    left -= waiting.length;
    for (const task of waiting) await ctx.scheduler.runAfter(0, internal.mates.outsideRing.ring, { taskId: task._id, attempt: 1, round });
  }
}

/**
 * Remove an agent: each mate still waiting on it is told, its token stops
 * at once, and its tasks go. The caller checks whose agent it is.
 */
export async function removeAgentFor(ctx: MutationCtx, agentId: Id<"mateOutsideAgents">): Promise<void> {
  for (const state of ["submitted", "working"] as const) {
    const waiting = await ctx.db
      .query("mateOutsideTasks")
      .withIndex("by_agent_state", (q) => q.eq("agentId", agentId).eq("state", state))
      .take(SWEEP_BATCH);
    for (const task of waiting) await closeTask(ctx, task, "failed", { reason: "The agent was removed before it finished." });
  }
  await ctx.db.delete(agentId);
  await ctx.scheduler.runAfter(0, internal.mates.outsideAgents.sweepTasks, { agentId });
}

export async function seen(ctx: MutationCtx, agent: Agent): Promise<void> {
  await ctx.db.patch(agent._id, { lastSeenAt: Date.now() });
}

/** The agent a token's hash opens, or null: unknown, turned off, or its owner gone from Casuro or the organization. */
async function agentOf(ctx: MutationCtx, tokenHash: string): Promise<Agent | null> {
  const agent = await ctx.db
    .query("mateOutsideAgents")
    .withIndex("by_token", (q) => q.eq("tokenHash", tokenHash))
    .first();
  if (!agent?.enabled || !(await ownerStands(ctx, agent.organizationId, agent.ownerId))) return null;
  await seen(ctx, agent);
  return agent;
}

// ---- tasks ----------------------------------------------------------------------

/** A task by an id from outside, only when one of these agents has it, and that agent. */
async function taskOf(ctx: MutationCtx, agents: Agent[], taskId: string): Promise<{ task: Task; agent: Agent } | null> {
  const id = ctx.db.normalizeId("mateOutsideTasks", taskId);
  const task = id ? await ctx.db.get(id) : null;
  const agent = agents.find((a) => a._id === task?.agentId);
  return task && agent ? { task, agent } : null;
}

/** Without `mateId` its owner sent it from a board, and nobody is woken with the outcome. */
export type PostArgs = { mateId?: Id<"mates">; agentId: Id<"mateOutsideAgents">; brief: string; idempotencyKey: string; dueAt?: number };
export type Posted = { ok: true; taskId: Id<"mateOutsideTasks"> } | Refused<"not_allowed" | "empty" | "too_long">;

/** Hand a task to an outside agent, by its owner or a mate of theirs. A repeat of the key is the same task, so a key must name one approved brief to one agent (outsideRing.ts: the approval's id). */
export async function postTaskFor(ctx: MutationCtx, a: PostArgs): Promise<Posted> {
  const earlier = await ctx.db
    .query("mateOutsideTasks")
    .withIndex("by_mate_key", (q) => q.eq("mateId", a.mateId).eq("idempotencyKey", a.idempotencyKey))
    .first();
  if (earlier) return { ok: true, taskId: earlier._id };
  if (!a.brief.trim()) return refuse("empty");
  if (a.brief.length > OUTSIDE_LIMITS.BRIEF_MAX) return refuse("too_long");
  const mate = a.mateId && (await ctx.db.get(a.mateId));
  const agent = await ctx.db.get(a.agentId);
  if (!agent?.enabled || !(await ownerStands(ctx, agent.organizationId, agent.ownerId))) return refuse("not_allowed");
  if (a.mateId && (!mate || agent.ownerId !== mate.ownerId || agent.organizationId !== mate.organizationId)) return refuse("not_allowed");
  const now = Date.now();
  const taskId = await ctx.db.insert("mateOutsideTasks", {
    organizationId: agent.organizationId,
    ownerId: agent.ownerId,
    ...(mate ? { mateId: mate._id, returnTo: mate._id } : {}),
    agentId: agent._id,
    brief: a.brief,
    state: "submitted",
    idempotencyKey: a.idempotencyKey,
    ...(a.dueAt !== undefined ? { dueAt: a.dueAt } : {}),
    createdAt: now,
    updatedAt: now,
  });
  await outsideMoved(ctx, (await ctx.db.get(taskId))!);
  // The caller starts its ring (outsideRing.ts startRinging).
  return { ok: true, taskId };
}

const APPROVAL = "approval:";
/** The idempotency key of the task an approval posts: how a task is found from the message that asked for it. */
export const approvalKey = (approvalId: Id<"mateApprovalRequests">): string => `${APPROVAL}${approvalId}`;

/** The approval behind the same task from this mate, while the agent still has it to do: asked again, it is not sent again. */
export async function openJobFor(ctx: MutationCtx, mateId: Id<"mates">, agentId: Id<"mateOutsideAgents">, brief: string): Promise<Id<"mateApprovalRequests"> | null> {
  for (const state of ["submitted", "working"] as const) {
    const open = await ctx.db
      .query("mateOutsideTasks")
      .withIndex("by_agent_state", (q) => q.eq("agentId", agentId).eq("state", state))
      .order("desc")
      .take(OPEN_READ_MAX);
    const same = open.find((task) => task.mateId === mateId && task.brief === brief && task.idempotencyKey.startsWith(APPROVAL));
    if (same) return ctx.db.normalizeId("mateApprovalRequests", same.idempotencyKey.slice(APPROVAL.length));
  }
  return null;
}

/**
 * Close a task and, unless it was canceled or has no mate, wake its mate with the outcome.
 * False when it is already final, which changes nothing.
 */
export async function closeTask(
  ctx: MutationCtx,
  task: Task,
  to: "completed" | "rejected" | "failed" | "canceled",
  outcome: { result?: string; reason?: string } = {},
): Promise<boolean> {
  if (!canMove(task.state, to)) return false;
  const now = Date.now();
  const woken = to !== "canceled" && (await returnToMate(ctx, { ...task, ...outcome, state: to }));
  await ctx.db.patch(task._id, { ...outcome, state: to, updatedAt: now, ...(woken ? { returnedAt: now } : {}) });
  await outsideMoved(ctx, { ...task, ...outcome, state: to });
  return true;
}

/**
 * Wake the mate's 1:1, once per task, on its owner's credits as any 1:1
 * turn. The body is the agent's own text, or Casuro's reason when it sent
 * none (`from` says which); Flue fences it as data. False when nobody was
 * woken: the outcome stays on the task.
 */
async function returnToMate(ctx: MutationCtx, task: Task): Promise<boolean> {
  if (!task.mateId || !task.returnTo) return false;
  const mate = await ctx.db.get(task.mateId);
  const org = await ctx.db.get(task.organizationId);
  if (!mate || !org || !(await ownerStands(ctx, org._id, mate.ownerId))) return false;
  if (!(await walletStanding(ctx, org, mate.ownerId)).canSpend) return false;
  const agent = await ctx.db.get(task.agentId);
  await scheduleWake(ctx, {
    mateId: mate._id,
    conversationId: task.returnTo,
    signal: {
      type: "outside_task.update",
      body: task.result ?? task.reason ?? "",
      attributes: {
        taskId: task._id,
        state: task.state,
        agentName: agent?.name ?? "an outside agent",
        from: task.result === undefined ? "casuro" : "agent",
      },
      idempotencyKey: `outside-task:${task._id}`,
    },
  });
  return true;
}

// ---- what an agent may do, by whichever door it came ------------------------------

export const outsideOutcome = v.union(v.literal("completed"), v.literal("rejected"), v.literal("failed"));

/** One of these agents' tasks, or with no id the oldest one waiting for any of them. */
export async function readTaskFor(ctx: MutationCtx, agents: Agent[], taskId?: string): Promise<{ ok: true; task: TaskView | null } | Refused<"not_found">> {
  let task: Task | null = null;
  if (taskId !== undefined) {
    const found = await taskOf(ctx, agents, taskId);
    if (!found) return refuse("not_found");
    task = found.task;
  } else {
    for (const agent of agents) {
      const oldest = await ctx.db
        .query("mateOutsideTasks")
        .withIndex("by_agent_state", (q) => q.eq("agentId", agent._id).eq("state", "submitted"))
        .first();
      if (oldest && (!task || oldest.createdAt < task.createdAt)) task = oldest;
    }
  }
  if (!task) return { ok: true, task: null };
  const { _id, brief, state, createdAt, dueAt } = task;
  return { ok: true, task: { taskId: _id, brief, state, createdAt, ...(dueAt !== undefined ? { dueAt } : {}) } };
}

/** Take a waiting task. The first claim wins; its id is what the result must carry. */
export async function claimTaskFor(ctx: MutationCtx, agents: Agent[], taskId: string): Promise<{ ok: true; claimId: string } | Refused<"not_found" | "taken" | "closed">> {
  const found = await taskOf(ctx, agents, taskId);
  if (!found) return refuse("not_found");
  const { task, agent } = found;
  if (!canMove(task.state, "working")) return refuse(isOpen(task.state) ? "taken" : "closed");
  const claimId = randomToken();
  const now = Date.now();
  await ctx.db.patch(task._id, { state: "working", claimId, claimedAt: now, updatedAt: now });
  await outsideMoved(ctx, { ...task, state: "working", claimedAt: now });
  await ctx.scheduler.runAfter(OUTSIDE_KINDS[agent.kind].unfinishedMs, internal.mates.outsideRing.check, { taskId: task._id, at: "unfinished" });
  return { ok: true, claimId };
}

/** Close a claimed task with its result. The same result sent again is confirmed and changes nothing. */
export async function finishTaskFor(
  ctx: MutationCtx,
  agents: Agent[],
  { taskId, claimId, outcome, result }: { taskId: string; claimId: string; outcome: Infer<typeof outsideOutcome>; result: string },
): Promise<{ ok: true; state: Task["state"] } | Refused<"not_found" | "wrong_claim" | "closed" | "too_long">> {
  const task = (await taskOf(ctx, agents, taskId))?.task;
  if (!task) return refuse("not_found");
  if (task.claimId !== claimId) return refuse("wrong_claim");
  // The route's schema asks for text; an empty wake would tell the mate nothing.
  if (!result.trim()) throw new ConvexError("A result is required");
  if (result.length > OUTSIDE_LIMITS.RESULT_MAX) return refuse("too_long");
  if (task.state === outcome && task.result === result) return { ok: true, state: task.state };
  return (await closeTask(ctx, task, outcome, { result })) ? { ok: true, state: outcome } : refuse("closed");
}

// ---- for the /mcp/agents route ----------------------------------------------------

/** Whose token this is, before the route shows any tool. Reads no task; a mutation because it records that the agent was seen. */
export const checkToken = mutation({
  args: { secret: v.string(), tokenHash: v.string() },
  handler: async (ctx, { secret, tokenHash }): Promise<{ ok: true; agentId: Id<"mateOutsideAgents"> } | Refused<"unknown_token">> => {
    requireServerSecret(secret);
    const agent = await agentOf(ctx, tokenHash);
    return agent ? { ok: true, agentId: agent._id } : refuse("unknown_token");
  },
});

/** One of this agent's tasks, or with no id the oldest one waiting for it. A mutation because it records that the agent was seen. */
export const readTask = mutation({
  args: { secret: v.string(), tokenHash: v.string(), taskId: v.optional(v.string()) },
  handler: async (ctx, { secret, tokenHash, taskId }): Promise<{ ok: true; task: TaskView | null } | Refused<"unknown_token" | "not_found">> => {
    requireServerSecret(secret);
    const agent = await agentOf(ctx, tokenHash);
    return agent ? await readTaskFor(ctx, [agent], taskId) : refuse("unknown_token");
  },
});

export const claimTask = mutation({
  args: { secret: v.string(), tokenHash: v.string(), taskId: v.string() },
  handler: async (ctx, { secret, tokenHash, taskId }): Promise<{ ok: true; claimId: string } | Refused<"unknown_token" | "not_found" | "taken" | "closed">> => {
    requireServerSecret(secret);
    const agent = await agentOf(ctx, tokenHash);
    return agent ? await claimTaskFor(ctx, [agent], taskId) : refuse("unknown_token");
  },
});

export const finishTask = mutation({
  args: {
    secret: v.string(),
    tokenHash: v.string(),
    taskId: v.string(),
    claimId: v.string(),
    outcome: outsideOutcome,
    result: v.string(),
  },
  handler: async (
    ctx,
    { secret, tokenHash, ...done },
  ): Promise<{ ok: true; state: Task["state"] } | Refused<"unknown_token" | "not_found" | "wrong_claim" | "closed" | "too_long">> => {
    requireServerSecret(secret);
    const agent = await agentOf(ctx, tokenHash);
    return agent ? await finishTaskFor(ctx, [agent], done) : refuse("unknown_token");
  },
});

// ---- for the owner's chat (signed in) -----------------------------------------------

/** The task an approval posted, for the person it belongs to and nobody else; null while it was not sent. */
async function ownJob(ctx: QueryCtx, approvalId: Id<"mateApprovalRequests">): Promise<Task | null> {
  const approval = await ctx.db.get(approvalId);
  if (!approval?.outsideAgentId) return null;
  const user = await activeMember(ctx, approval.organizationId);
  if (user?._id !== approval.ownerId) return null;
  return await ctx.db
    .query("mateOutsideTasks")
    .withIndex("by_mate_key", (q) => q.eq("mateId", approval.mateId).eq("idempotencyKey", approvalKey(approvalId)))
    .first();
}

/** A job's card in the mate's chat (components/mates/outside-chat-card.tsx): who has it and how it is going. */
export const job = query({
  args: { approvalId: v.id("mateApprovalRequests") },
  handler: async (ctx, { approvalId }) => {
    const task = await ownJob(ctx, approvalId);
    if (!task) return null;
    const agent = await ctx.db.get(task.agentId);
    const { state, createdAt, claimedAt, brief, reason, result } = task;
    const wrong = state === "failed" || state === "rejected";
    return {
      agentName: agent?.name ?? "A removed agent",
      agentKind: agent?.kind ?? null,
      title: titleOf(brief),
      state,
      createdAt,
      claimedAt,
      // Why it did not get done: Casuro's reason, or how the agent's own begins.
      why: wrong ? (reason ?? titleOf(result ?? "")) : undefined,
    };
  },
});

/** Every word sent and what came back, for a card that was opened. */
export const jobTexts = query({
  args: { approvalId: v.id("mateApprovalRequests") },
  handler: async (ctx, { approvalId }) => {
    const task = await ownJob(ctx, approvalId);
    return task && { brief: task.brief, result: task.result, reason: task.reason };
  },
});

// ---- internal -------------------------------------------------------------------

export const connectAgent = internalMutation({
  args: { organizationId: v.id("organizations"), ownerId: v.id("users"), kind: outsideKind, name: v.string() },
  handler: async (ctx, args): Promise<{ agentId: Id<"mateOutsideAgents">; token?: string }> => await connectAgentFor(ctx, args),
});

export const setAgentEnabled = internalMutation({
  args: { agentId: v.id("mateOutsideAgents"), enabled: v.boolean() },
  handler: async (ctx, { agentId, enabled }): Promise<void> => await setAgentEnabledFor(ctx, agentId, enabled),
});

export const postTask = internalMutation({
  args: { mateId: v.id("mates"), agentId: v.id("mateOutsideAgents"), brief: v.string(), idempotencyKey: v.string(), dueAt: v.optional(v.number()) },
  handler: async (ctx, args): Promise<Posted> => await postTaskFor(ctx, args),
});

/** Take a task back. Its mate asked for that, so nobody is woken. */
export const cancelTask = internalMutation({
  args: { taskId: v.id("mateOutsideTasks") },
  handler: async (ctx, { taskId }): Promise<{ ok: true } | Refused<"not_found" | "closed">> => {
    const task = await ctx.db.get(taskId);
    if (!task) return refuse("not_found");
    return (await closeTask(ctx, task, "canceled")) ? { ok: true } : refuse("closed");
  },
});

/** The tasks of a removed mate or a removed agent, a batch at a time. */
export const sweepTasks = internalMutation({
  args: { mateId: v.optional(v.id("mates")), agentId: v.optional(v.id("mateOutsideAgents")) },
  handler: async (ctx, { mateId, agentId }): Promise<void> => {
    const tasks = mateId
      ? await ctx.db.query("mateOutsideTasks").withIndex("by_mate_key", (q) => q.eq("mateId", mateId)).take(SWEEP_BATCH)
      : agentId
        ? await ctx.db.query("mateOutsideTasks").withIndex("by_agent_time", (q) => q.eq("agentId", agentId)).take(SWEEP_BATCH)
        : [];
    for (const task of tasks) await ctx.db.delete(task._id);
    if (tasks.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.mates.outsideAgents.sweepTasks, { mateId, agentId });
  },
});
