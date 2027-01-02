import { ConvexError, v, type Infer } from "convex/values";
import { internalAction, internalMutation, mutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { walletStanding } from "../billing/credits";
import { decryptSecret } from "../lib/keycrypto";
import { LIMITS, agentPrincipal } from "../lib/mateChannels";
import { OUTSIDE_KINDS, spellMs, wakeUrlOf, type OutsideKind } from "../lib/outsideKinds";
import { deliverTask, failedToCall, passes } from "../lib/mcpEvents";
import { requireServerSecret } from "../lib/serverSecret";
import { addJobCard, isWorkOpen, outsideJobKey, outsideNotSent, ownWords, readsNotes, setWork } from "./boardWork";
import { scheduleWake } from "./channelWake";
import { answered, liveSubscriptionsOf, noteAnswer } from "./dotSubscriptions";
import { isActiveMember } from "./index";
import { OUTSIDE_LIMITS, approvalKey, closeTask, openJobFor, ownerStands, postTaskFor, titleOf } from "./outsideAgents";
import { defaultProjectFor, projectNamed, projectsSeenBy, seesProject } from "./projects";
import { mateImage, preview, pushToUser } from "./push";
import { isLocked } from "./locked";

// Handing work to an outside agent (docs/mcp-server.md, "Outside agents"):
// the mate asks, its owner approves the whole brief (mates/approvals.ts) or
// has said "Always allow" for that agent (`autoSend`),
// the task is posted, and the agent is rung with the task's id and nothing
// else: at its webhook, or at each address its owner's dots watch from
// (mates/dots.ts). The agent reads the brief over its own door. A ring
// that answered proves nothing; the claim does, so the timers watch for it.
// What differs per kind of agent is in lib/outsideKinds.ts; a kind nothing
// wakes is never rung, and finds the task when it next looks.

/** The waits before a ring that failed is tried again, all inside RING_AGAIN_MS. */
export const RING_BACKOFF_MS = [5_000, 30_000] as const;
/** Not claimed after this long: rung once more. */
export const RING_AGAIN_MS = 2 * 60 * 1000;
/** Approval requests one owner may have waiting, as approvals.ts reads them. */
const PENDING_READ_MAX = 200;
/** Tasks one mate may have waiting on its owner's yes. */
const WAITING_MAX = 5;
/** Unfinished tasks an agent may have before the next is asked about again, whatever its owner allowed: a mate in a loop stops here. */
const UNASKED_OPEN_MAX = 20;
/** The attempt that is not tried again. */
const LAST_ATTEMPT = RING_BACKOFF_MS.length + 1;
const AGENTS_READ_MAX = 50;
/** How long a ring may take to be answered. */
const RING_TIMEOUT_MS = 10_000;

export type RingOutcome = { kind: "accepted" | "retry" | "refused"; status: string };

/**
 * One POST to the agent's webhook: the task's id, never its brief. A
 * redirect is not followed, so it cannot lead off the allowed host. The
 * status it returns is safe to log and show: no address, key or answer.
 */
export async function sendRing(ring: { kind: OutsideKind; url: string; key: string; taskId: string }, fetcher: typeof fetch = fetch): Promise<RingOutcome> {
  const url = wakeUrlOf(ring.kind, ring.url);
  if (!url) return { kind: "refused", status: "webhook address not allowed" };
  try {
    const { status } = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ring.key}` },
      body: JSON.stringify({ task_id: ring.taskId }),
      redirect: "manual",
      signal: AbortSignal.timeout(RING_TIMEOUT_MS),
    });
    // xAI: 200 means the routine took the request; any other answer, that no run started.
    if (status === 200) return { kind: "accepted", status: `HTTP ${status}` };
    return { kind: passes(status) ? "retry" : "refused", status: `HTTP ${status}` };
  } catch (error) {
    return failedToCall(error);
  }
}

// ---- ringing --------------------------------------------------------------------

/** Ring a task just posted, if its agent is one that is woken, and set the timers that watch for its claim. */
async function startRinging(ctx: MutationCtx, taskId: Id<"mateOutsideTasks">, kind: OutsideKind): Promise<void> {
  const { wake, unclaimedMs } = OUTSIDE_KINDS[kind];
  if (wake) {
    await ctx.scheduler.runAfter(0, internal.mates.outsideRing.ring, { taskId, attempt: 1, round: 1 });
    await ctx.scheduler.runAfter(RING_AGAIN_MS, internal.mates.outsideRing.check, { taskId, at: "ring_again" });
  }
  await ctx.scheduler.runAfter(unclaimedMs, internal.mates.outsideRing.check, { taskId, at: "unclaimed" });
}

/** What a ring needs: the webhook, or the subscriptions and when the task was given. */
type RingTarget =
  | { by: "webhook"; kind: OutsideKind; url: string; keySealed: string }
  | { by: "subscription"; at: number; to: { subscriptionId: string; url: string; keySealed: string }[] };

/** What a ring needs, counted as one, or null when nothing is to be rung: claimed, closed, the agent off, its owner gone, without a webhook, or watching from nowhere, which is said on the task. */
export const beginRing = internalMutation({
  args: { taskId: v.id("mateOutsideTasks") },
  handler: async (ctx, { taskId }): Promise<RingTarget | null> => {
    const task = await ctx.db.get(taskId);
    if (task?.state !== "submitted") return null;
    const agent = await ctx.db.get(task.agentId);
    if (!agent?.enabled || !(await ownerStands(ctx, agent.organizationId, agent.ownerId))) return null;
    const counted = { ringCount: (task.ringCount ?? 0) + 1, ringNextAt: undefined };
    if (OUTSIDE_KINDS[agent.kind].wake?.by === "subscription") {
      const live = await liveSubscriptionsOf(ctx, agent.ownerId);
      await ctx.db.patch(taskId, live.length ? counted : { ringStatus: "it is not watching for tasks yet", ringAccepted: false, ringNextAt: undefined });
      if (!live.length) return null;
      return { by: "subscription", at: task.createdAt, to: live.map((row) => ({ subscriptionId: row.subscriptionId, url: row.url, keySealed: row.secretSealed })) };
    }
    if (!agent.webhookUrl || !agent.webhookKeySealed) return null;
    await ctx.db.patch(taskId, counted);
    return { by: "webhook", kind: agent.kind, url: agent.webhookUrl, keySealed: agent.webhookKeySealed };
  },
});

/** Record a ring's outcome, and what each watching address answered, and try again shortly when it may yet work. */
export const settleRing = internalMutation({
  args: { taskId: v.id("mateOutsideTasks"), attempt: v.number(), round: v.number(), status: v.string(), accepted: v.boolean(), retry: v.boolean(), answers: v.optional(v.array(answered)) },
  handler: async (ctx, { taskId, attempt, round, status, accepted, retry, answers = [] }): Promise<void> => {
    for (const answer of answers) await noteAnswer(ctx, answer);
    const task = await ctx.db.get(taskId);
    if (!task) return;
    const wait = retry && task.state === "submitted" ? RING_BACKOFF_MS[attempt - 1] : undefined;
    await ctx.db.patch(taskId, { ringStatus: status, ringAccepted: accepted, ringNextAt: wait === undefined ? undefined : Date.now() + wait });
    if (wait !== undefined) await ctx.scheduler.runAfter(wait, internal.mates.outsideRing.ring, { taskId, attempt: attempt + 1, round });
  },
});

/** One ring at one address; `call` is given its key. */
async function ringWith(keySealed: string, call: (key: string) => Promise<RingOutcome>): Promise<RingOutcome> {
  let key: string;
  try {
    key = await decryptSecret(keySealed);
  } catch {
    // The vault could not open the key; its error stays out of the row.
    return { kind: "retry", status: "the webhook key could not be opened" };
  }
  return await call(key);
}

/** Every address told of a task: one that took it is enough, and one that may yet is worth another try. */
async function ringAll(to: Extract<RingTarget, { by: "subscription" }>["to"], event: { id: string; taskId: string; at: number }): Promise<RingOutcome & { answers: Infer<typeof answered>[] }> {
  const answers: Infer<typeof answered>[] = [];
  const outcomes = await Promise.all(
    to.map(({ keySealed, ...at }) =>
      ringWith(keySealed, async (secret) => {
        const { gone, ...outcome } = await deliverTask({ ...at, secret }, event);
        if (outcome.kind !== "retry") answers.push({ subscriptionId: at.subscriptionId, answer: gone ? "gone" : outcome.kind === "accepted" ? "took" : "refused" });
        return outcome;
      }),
    ),
  );
  return { ...(outcomes.find((o) => o.kind === "accepted") ?? outcomes.find((o) => o.kind === "retry") ?? outcomes[0]), answers };
}

/** `round` tells a new ring from a retry of the same one, which a subscriber may drop as a repeat. */
export const ring = internalAction({
  args: { taskId: v.id("mateOutsideTasks"), attempt: v.number(), round: v.number() },
  handler: async (ctx, { taskId, attempt, round }): Promise<void> => {
    const target: RingTarget | null = await ctx.runMutation(internal.mates.outsideRing.beginRing, { taskId });
    if (!target) return;
    const outcome: RingOutcome & { answers?: Infer<typeof answered>[] } =
      target.by === "webhook"
        ? await ringWith(target.keySealed, (key) => sendRing({ kind: target.kind, url: target.url, key, taskId }))
        : await ringAll(target.to, { id: `task:${taskId}:${round}`, taskId, at: target.at });
    // eslint-disable-next-line no-console -- a ring that failed, before its retry
    if (outcome.kind !== "accepted") console.warn(`[outside] ring ${attempt} of ${taskId}: ${outcome.status}`);
    await ctx.runMutation(internal.mates.outsideRing.settleRing, { taskId, attempt, round, status: outcome.status, accepted: outcome.kind === "accepted", retry: outcome.kind === "retry", ...(outcome.answers ? { answers: outcome.answers } : {}) });
  },
});

/** What holds for a task's agent. One removed closed its tasks first (removeAgentFor), so it is always there. */
async function policyOf(ctx: MutationCtx, task: Doc<"mateOutsideTasks">) {
  const agent = await ctx.db.get(task.agentId);
  return OUTSIDE_KINDS[agent?.kind ?? "grok_bot"];
}

/** A task's timers. Each looks at the task as it is now: a claim ends the ringing, a final state ends everything. */
export const check = internalMutation({
  args: { taskId: v.id("mateOutsideTasks"), at: v.union(v.literal("ring_again"), v.literal("unclaimed"), v.literal("unfinished")) },
  handler: async (ctx, { taskId, at }): Promise<void> => {
    const task = await ctx.db.get(taskId);
    if (!task) return;
    if (task.state === "submitted") {
      if (at === "ring_again") await ctx.scheduler.runAfter(0, internal.mates.outsideRing.ring, { taskId, attempt: LAST_ATTEMPT, round: 2 });
      if (at === "unclaimed") {
        const { unclaimedMs, unclaimedHint, wake } = await policyOf(ctx, task);
        const failed = task.ringStatus && !task.ringAccepted ? `It could not be woken (${task.ringStatus})` : undefined;
        // A webhook is put right by connecting again; the others by their hint.
        const unheard = failed && wake?.by === "webhook" ? `${failed}: remove it in Settings > Agents and connect it again.` : [failed, unclaimedHint].filter(Boolean).join(". ");
        await closeTask(ctx, task, "failed", { reason: `It did not pick up the task within ${spellMs(unclaimedMs)}.${unheard ? ` ${unheard}` : ""}` });
      }
    } else if (task.state === "working" && at === "unfinished") {
      // Set by the claim (outsideAgents.ts claimTask).
      await closeTask(ctx, task, "failed", { reason: `It took the task but did not finish within ${spellMs((await policyOf(ctx, task)).unfinishedMs)}.` });
    }
  },
});

// ---- the mate asks, the owner approves ----------------------------------------------

/** Whether a task wakes it; one that is not woken takes it when it next looks. */
export const isWoken = (agent: Doc<"mateOutsideAgents">): boolean => OUTSIDE_KINDS[agent.kind].wake !== null;

/** The outside agents a mate may hand work to: its owner's, turned on. */
export async function outsideAgentsOf(ctx: QueryCtx | MutationCtx, mate: Doc<"mates">): Promise<Doc<"mateOutsideAgents">[]> {
  if (isLocked(mate)) return [];
  const agents = await ctx.db
    .query("mateOutsideAgents")
    .withIndex("by_org_owner", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId))
    .take(AGENTS_READ_MAX);
  return agents.filter((agent) => agent.enabled);
}

/** Whether a task goes to this agent without asking its owner: they always allow it, no other person wrote on its card, and not too many are open. */
export async function goesUnasked(ctx: MutationCtx, agent: Doc<"mateOutsideAgents">, card?: Doc<"mateBoardCards">): Promise<boolean> {
  if (!agent.autoSend || (card && !ownWords(card, agent.ownerId))) return false;
  let open = 0;
  for (const state of ["submitted", "working"] as const) {
    const tasks = await ctx.db
      .query("mateOutsideTasks")
      .withIndex("by_agent_state", (q) => q.eq("agentId", agent._id).eq("state", state))
      .take(UNASKED_OPEN_MAX - open);
    open += tasks.length;
    if (open >= UNASKED_OPEN_MAX) return false;
  }
  return true;
}

/**
 * Ask a mate's owner to send this task to that agent of theirs: an approval
 * that holds the whole of it, and approving it posts exactly that. The same
 * task asked twice is one request (`repeat`). `quiet` when the owner is the
 * one asking, from a board. `approved` when they always allow this agent: the
 * request is made already answered, for the caller to act on (onOutsideAnswer).
 */
export async function askToSend(
  ctx: MutationCtx,
  { mate, agent, task, quiet, approved }: { mate: Doc<"mates">; agent: Doc<"mateOutsideAgents">; task: string; quiet?: boolean; approved?: boolean },
): Promise<{ ok: true; approvalId: Id<"mateApprovalRequests">; repeat: boolean } | { ok: false; reason: string }> {
  if (!task.trim()) return { ok: false, reason: "the task is empty." };
  if (task.length > OUTSIDE_LIMITS.BRIEF_MAX) return { ok: false, reason: `the task is over ${OUTSIDE_LIMITS.BRIEF_MAX} characters.` };
  const now = Date.now();
  const pending = await ctx.db
    .query("mateApprovalRequests")
    .withIndex("by_owner_status", (q) => q.eq("ownerId", mate.ownerId).eq("status", "pending"))
    .take(PENDING_READ_MAX);
  const waiting = pending.filter((row) => row.mateId === mate._id && row.outsideAgentId !== undefined && row.expiresAt > now);
  const same = waiting.find((row) => row.outsideAgentId === agent._id && row.detail === task);
  if (same) return { ok: true, approvalId: same._id, repeat: true };
  if (!approved && waiting.length >= WAITING_MAX) return { ok: false, reason: `${WAITING_MAX} tasks already wait for your owner's yes. They must answer those first.` };
  const approvalId = await ctx.db.insert("mateApprovalRequests", {
    organizationId: mate.organizationId,
    outsideAgentId: agent._id,
    mateId: mate._id,
    ownerId: mate.ownerId,
    requesterId: agentPrincipal(mate.organizationId, mate._id),
    scope: "outside_agent",
    level: "full",
    detail: task,
    ...(approved ? { status: "approved" as const, decidedAt: now } : { status: "pending" as const }),
    createdAt: now,
    expiresAt: now + LIMITS.APPROVAL_TTL_MS,
  });
  if (approved) return { ok: true, approvalId, repeat: false };
  await ctx.scheduler.runAfter(LIMITS.APPROVAL_TTL_MS, internal.mates.approvals.expire, { approvalId });
  if (!quiet) {
    await pushToUser(ctx, mate.ownerId, {
      title: mate.name,
      body: `Needs your approval to send ${agent.name}: ${preview(task)}`,
      opens: { accountId: mate.organizationId, mateId: mate._id },
      from: { sender: mate._id, image: await mateImage(ctx, mate) },
    });
  }
  return { ok: true, approvalId, repeat: false };
}

/**
 * Send a card's text to its owner's agent with nobody to wake and no credits
 * used: the outcome is on the card and nowhere else. The owner has agreed to
 * these words (board.ts start), so there is no approval to wait for.
 */
export async function sendQuietly(ctx: MutationCtx, a: { agent: Doc<"mateOutsideAgents">; brief: string; idempotencyKey: string }): Promise<void> {
  const posted = await postTaskFor(ctx, { agentId: a.agent._id, brief: a.brief, idempotencyKey: a.idempotencyKey });
  if (!posted.ok) throw new ConvexError(posted.reason === "too_long" ? `The task is over ${OUTSIDE_LIMITS.BRIEF_MAX} characters.` : "This task cannot be sent.");
  await startRinging(ctx, posted.taskId, a.agent.kind);
}

/**
 * ask_outside_agent: nothing leaves here until the owner approves, unless
 * they always allow this agent (`sent`, see goesUnasked). The job
 * is a card from the moment it is asked for: the
 * one named by `card`, else a new one in `project`, else in the default one.
 */
export const askForAgent = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), agent: v.string(), task: v.string(), project: v.optional(v.string()), card: v.optional(v.string()) },
  handler: async (ctx, { secret, mateId, agent: agentName, task, project: projectName, card: cardId }): Promise<{ ok: true; approvalId: Id<"mateApprovalRequests">; agent: string; woken: boolean; sent: boolean } | { ok: false; reason: string }> => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate || !(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) return { ok: false, reason: "your owner is no longer in the organization." };
    const agents = await outsideAgentsOf(ctx, mate);
    const wanted = agentName.trim().toLowerCase();
    const named = agents.filter((a) => a.name.toLowerCase() === wanted);
    if (named.length !== 1) {
      const names = agents.map((a) => a.name).join(", ") || "none";
      return { ok: false, reason: named.length ? `more than one outside agent is called "${agentName}".` : `no outside agent is called "${agentName}". Connected: ${names}.` };
    }
    const [agent] = named;
    const answer = (approvalId: Id<"mateApprovalRequests">, sent: boolean) => ({ ok: true as const, approvalId, agent: agent.name, woken: isWoken(agent), sent });
    const open = agent.autoSend ? await openJobFor(ctx, mate._id, agent._id, task) : null;
    if (open) return answer(open, true);
    const place = await cardPlaceFor(ctx, mate, agent, { projectName, cardId });
    if ("reason" in place) return { ok: false, reason: place.reason };
    const approved = await goesUnasked(ctx, agent, place.card);
    const org = await ctx.db.get(mate.organizationId);
    if (approved && !(org && (await walletStanding(ctx, org, mate.ownerId)).canSpend)) return { ok: false, reason: "your owner is out of credits, so you could not receive the result." };
    const asked = await askToSend(ctx, { mate, agent, task, approved });
    if (!asked.ok) return asked;
    if (!asked.repeat) {
      const assignee = { kind: "outside" as const, id: agent._id };
      const card =
        place.card ??
        (await addJobCard(ctx, place.project ?? (await defaultProjectFor(ctx, mate.organizationId, mate.ownerId)), {
          title: titleOf(task),
          notes: task,
          creator: { kind: "mate", id: mate._id },
          assignee,
          ownerId: mate.ownerId,
        }));
      await ctx.db.patch(card._id, { assignee });
      await setWork(
        ctx,
        card,
        { state: "waiting_ok", approvalId: asked.approvalId },
        { jobKey: outsideJobKey(mate._id, approvalKey(asked.approvalId)), chatUserId: mate.ownerId, chatMateId: mate._id },
      );
      if (approved) await onOutsideAnswer(ctx, (await ctx.db.get(asked.approvalId))!, "approved");
    }
    // The same task asked for before "Always allow" still waits for its own answer.
    return answer(asked.approvalId, approved && !asked.repeat);
  },
});

/** Where a job's card is: one the owner sees that nobody works on, or a project of theirs. Neither named, neither returned. */
async function cardPlaceFor(
  ctx: MutationCtx,
  mate: Doc<"mates">,
  agent: Doc<"mateOutsideAgents">,
  a: { projectName?: string; cardId?: string },
): Promise<{ card?: Doc<"mateBoardCards">; project?: Doc<"mateProjects"> } | { reason: string }> {
  if (a.cardId) {
    const id = ctx.db.normalizeId("mateBoardCards", a.cardId);
    const card = id && (await ctx.db.get(id));
    const project = card && (await ctx.db.get(card.projectId));
    if (!card || !project || project.organizationId !== mate.organizationId || !seesProject(project, mate.ownerId)) return { reason: "there is no such card." };
    if (!readsNotes(card, mate.ownerId)) return { reason: "that card came from someone else's chat." };
    // A mate may pass on a card it was given itself, never one someone else has in hand.
    const own = card.assignee?.kind === "mate" && card.assignee.id === mate._id;
    if (isWorkOpen(card.work) && !own) return { reason: "that card is already being worked on." };
    const free = !card.assignee || own || (card.assignee.kind === "outside" && card.assignee.id === agent._id);
    if (!free) return { reason: "that card is given to someone else." };
    return { card };
  }
  if (!a.projectName) return {};
  const project = await projectNamed(ctx, mate.organizationId, mate.ownerId, a.projectName);
  if (project) return { project };
  const names = (await projectsSeenBy(ctx, mate.organizationId, mate.ownerId)).map((p) => p.name).join(", ") || "none";
  return { reason: `no single project is called "${a.projectName}". Projects: ${names}.` };
}

/**
 * What an answered request to send a task does (approvals.ts): approved, the
 * task is posted and rung; declined or expired, nothing is sent and the mate
 * is told, on its owner's credits as any 1:1 turn.
 */
export async function onOutsideAnswer(ctx: MutationCtx, row: Doc<"mateApprovalRequests">, outcome: "approved" | "denied" | "expired"): Promise<void> {
  if (!row.outsideAgentId) return;
  const agent = await ctx.db.get(row.outsideAgentId);
  const mate = await ctx.db.get(row.mateId);
  const org = await ctx.db.get(row.organizationId);
  const canWake = !!mate && !!org && (await walletStanding(ctx, org, mate.ownerId)).canSpend;
  if (outcome === "approved") {
    // Without credits the mate could not be woken with the result.
    if (mate && !canWake) throw new ConvexError("You are out of credits, so your mate could not receive the result. Add credits, then send it.");
    const posted = await postTaskFor(ctx, { mateId: row.mateId, agentId: row.outsideAgentId, brief: row.detail, idempotencyKey: approvalKey(row._id) });
    // Thrown, so the approval is undone with it and the owner sees why.
    if (!posted.ok) throw new ConvexError(agent?.enabled ? "This task can no longer be sent." : "That agent is turned off or removed.");
    await startRinging(ctx, posted.taskId, agent!.kind);
    return;
  }
  await outsideNotSent(ctx, outsideJobKey(row.mateId, approvalKey(row._id)), outcome);
  if (!mate || !canWake) return;
  const why = outcome === "denied" ? "Your owner declined to send this task" : "Your owner did not answer within a day";
  await scheduleWake(ctx, {
    mateId: mate._id,
    conversationId: mate._id,
    signal: {
      type: "outside_task.update",
      body: `${why}, so nothing was sent.`,
      attributes: { approvalId: row._id, state: outcome === "denied" ? "rejected" : "expired", agentName: agent?.name ?? "an outside agent", from: "casuro" },
      idempotencyKey: `outside-approval:${row._id}`,
    },
  });
}
