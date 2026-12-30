import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  OUTSIDE_LIMITS,
  cancelTask,
  checkToken,
  claimTask,
  closeTask,
  connectAgent,
  finishTask,
  postTask,
  readTask,
  removeAgentFor,
  setAgentEnabled,
} from "../apps/web/convex/mates/outsideAgents.ts";
import { remove } from "../apps/web/convex/mates/index.ts";
import { deleteByClerkId } from "../apps/web/convex/core/users/deletion.ts";
import { backend } from "./events-reads-db.mjs";

// Outside agents (convex/mates/outsideAgents.ts): a mate's task, its claim
// and its result, against the in-memory Convex. A wake is an outbox row.

const SECRET = "glue";
const ACME = "organizations:acme";
const sha = (text) => createHash("sha256").update(text).digest("hex");

let saved;
beforeAll(() => {
  saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
});
afterAll(() => {
  if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = saved;
});

async function world({ plan = "enterprise" } = {}) {
  const people = ["pat", "sam"];
  const b = backend(
    {
      organizations: [{ _id: ACME, name: "Acme", plan, memberCount: 2 }],
      users: people.map((id) => ({ _id: `users:${id}`, clerkId: `clerk-${id}`, firstName: id, email: `${id}@acme.test` })),
      memberships: people.map((id) => ({ _id: `memberships:${id}`, orgId: ACME, userId: `users:${id}`, role: id === "sam" ? "owner" : "member", status: "active" })),
      mates: people.map((id) => ({ _id: `mates:${id}`, organizationId: ACME, ownerId: `users:${id}`, name: `${id}'s mate`, instructions: "" })),
    },
    { identity: { subject: "clerk-pat" } },
  );
  const run = (fn, args) => fn._handler(b.execution(), args);
  const connect = async (who, name = "Grok") => {
    const made = await run(connectAgent, { organizationId: ACME, ownerId: `users:${who}`, kind: "grok_bot", name });
    const call = (fn, args = {}) => run(fn, { secret: SECRET, tokenHash: sha(made.token), ...args });
    return {
      ...made,
      check: () => call(checkToken),
      read: (taskId) => call(readTask, taskId === undefined ? {} : { taskId }),
      claim: (taskId) => call(claimTask, { taskId }),
      finish: (taskId, claimId, result = "Done: 42", outcome = "completed") => call(finishTask, { taskId, claimId, outcome, result }),
    };
  };
  const agent = await connect("pat");
  const post = (over = {}) => run(postTask, { mateId: "mates:pat", agentId: agent.agentId, brief: "Find the number", idempotencyKey: "k1", ...over });
  const task = (id) => b.tables.mateOutsideTasks.find((t) => t._id === id);
  const wakes = () => b.tables.mateWakeDeliveries ?? [];
  return { b, run, connect, agent, post, task, wakes };
}

async function claimed(options) {
  const w = await world(options);
  const { taskId } = await w.post();
  const { claimId } = await w.agent.claim(taskId);
  return { ...w, taskId, claimId };
}

test("the token is in connectAgent's answer and only its hash is stored", async () => {
  const w = await world();
  expect(w.agent.token).toMatch(/^coa_[A-Za-z0-9_-]{43}$/);
  const [row] = w.b.tables.mateOutsideAgents;
  expect(row.tokenHash).toBe(sha(w.agent.token));
  expect(JSON.stringify(w.b.tables)).not.toContain(w.agent.token.slice(4));
});

test("read gives the oldest waiting task, then a claim and a result go through", async () => {
  const w = await world();
  expect(await w.agent.read()).toEqual({ ok: true, task: null });
  const first = await w.post();
  await w.post({ brief: "Second", idempotencyKey: "k2" });
  w.task(first.taskId).createdAt -= 1000;
  const { task } = await w.agent.read();
  expect(task).toEqual({ taskId: first.taskId, brief: "Find the number", state: "submitted", createdAt: w.task(first.taskId).createdAt });
  expect(w.b.tables.mateOutsideAgents[0].lastSeenAt).toBeNumber();
  const { claimId } = await w.agent.claim(first.taskId);
  expect((await w.agent.read()).task.brief).toBe("Second");
  expect((await w.agent.read(first.taskId)).task.state).toBe("working");
  expect(await w.agent.finish(first.taskId, claimId)).toEqual({ ok: true, state: "completed" });
  expect(w.task(first.taskId)).toMatchObject({ state: "completed", result: "Done: 42", returnedAt: expect.any(Number) });
  expect(w.wakes()).toHaveLength(1);
  expect(w.wakes()[0]).toMatchObject({
    mateId: "mates:pat",
    conversationId: "mates:pat",
    signal: {
      type: "outside_task.update",
      body: "Done: 42",
      attributes: { taskId: first.taskId, state: "completed", agentName: "Grok", from: "agent" },
      idempotencyKey: `outside-task:${first.taskId}`,
    },
  });
});

test("1: of two claims one wins and the other is refused", async () => {
  const w = await world();
  const { taskId } = await w.post();
  const answers = [await w.agent.claim(taskId), await w.agent.claim(taskId)];
  expect(answers[0]).toEqual({ ok: true, claimId: w.task(taskId).claimId });
  expect(answers[1]).toEqual({ ok: false, reason: "taken" });
});

test("2: a result with no claim, or the wrong claimId, is refused", async () => {
  const w = await world();
  const { taskId } = await w.post();
  for (const claimId of ["", "made-up"]) expect(await w.agent.finish(taskId, claimId)).toEqual({ ok: false, reason: "wrong_claim" });
  expect(w.task(taskId).state).toBe("submitted");
  await w.agent.claim(taskId);
  expect(await w.agent.finish(taskId, "made-up")).toEqual({ ok: false, reason: "wrong_claim" });
  expect(w.task(taskId).state).toBe("working");
  expect(w.wakes()).toHaveLength(0);
});

test("3: the same result sent twice wakes the mate once", async () => {
  const w = await claimed();
  expect(await w.agent.finish(w.taskId, w.claimId)).toEqual({ ok: true, state: "completed" });
  const after = { ...w.task(w.taskId) };
  expect(await w.agent.finish(w.taskId, w.claimId)).toEqual({ ok: true, state: "completed" });
  expect(w.task(w.taskId)).toEqual(after);
  expect(w.wakes()).toHaveLength(1);
});

test("4: an agent cannot read, claim or finish another agent's task", async () => {
  const w = await claimed();
  // Another person's agent, and another agent of the same person.
  for (const other of [await w.connect("sam"), await w.connect("pat", "Second")]) {
    expect(await other.read()).toEqual({ ok: true, task: null });
    for (const answer of [await other.read(w.taskId), await other.claim(w.taskId), await other.finish(w.taskId, w.claimId)]) {
      expect(answer).toEqual({ ok: false, reason: "not_found" });
    }
  }
  expect(w.task(w.taskId).state).toBe("working");
});

test("5: a disabled agent, an owner who left or was deleted, and an unknown token are refused", async () => {
  const breaks = {
    disabled: (w) => w.run(setAgentEnabled, { agentId: w.agent.agentId, enabled: false }),
    left: (w) => (w.b.tables.memberships.find((m) => m.userId === "users:pat").status = "removed"),
    gone: (w) => w.b.execution().db.delete("memberships:pat"),
    deleted: (w) => (w.b.tables.users.find((u) => u._id === "users:pat").deletedAt = 1),
    rotated: (w) => (w.b.tables.mateOutsideAgents[0].tokenHash = "other"),
  };
  for (const [name, breakIt] of Object.entries(breaks)) {
    const w = await claimed();
    await breakIt(w);
    for (const answer of [await w.agent.check(), await w.agent.read(), await w.agent.read(w.taskId), await w.agent.claim(w.taskId), await w.agent.finish(w.taskId, w.claimId)]) {
      expect({ name, answer }).toEqual({ name, answer: { ok: false, reason: "unknown_token" } });
    }
    if (name !== "rotated") expect(await w.post({ idempotencyKey: "k2" })).toEqual({ ok: false, reason: "not_allowed" });
    expect(w.task(w.taskId).state).toBe("working");
  }
  const w = await claimed();
  await w.run(setAgentEnabled, { agentId: w.agent.agentId, enabled: false });
  await w.run(setAgentEnabled, { agentId: w.agent.agentId, enabled: true });
  expect(await w.agent.check()).toEqual({ ok: true, agentId: w.agent.agentId });
  expect((await w.agent.read()).ok).toBe(true);
});

test("the server secret is checked first", async () => {
  const w = await world();
  const tokenHash = sha(w.agent.token);
  for (const [fn, args] of [
    [checkToken, {}],
    [readTask, {}],
    [claimTask, { taskId: "x" }],
    [finishTask, { taskId: "x", claimId: "x", outcome: "completed", result: "" }],
  ]) {
    await expect(w.run(fn, { secret: "wrong", tokenHash, ...args })).rejects.toThrow("Invalid server secret");
  }
});

test("6: a final task cannot change", async () => {
  for (const outcome of ["completed", "rejected", "failed"]) {
    const w = await claimed();
    await w.agent.finish(w.taskId, w.claimId, "First", outcome);
    const after = { ...w.task(w.taskId) };
    expect(after.state).toBe(outcome);
    expect(await w.agent.finish(w.taskId, w.claimId, "Second", outcome)).toEqual({ ok: false, reason: "closed" });
    expect(await w.agent.finish(w.taskId, w.claimId, "First", outcome === "failed" ? "completed" : "failed")).toEqual({ ok: false, reason: "closed" });
    expect(await w.agent.claim(w.taskId)).toEqual({ ok: false, reason: "closed" });
    expect(await w.run(cancelTask, { taskId: w.taskId })).toEqual({ ok: false, reason: "closed" });
    expect(await closeTask(w.b.execution(), w.task(w.taskId), "failed", { reason: "late" })).toBe(false);
    expect(w.task(w.taskId)).toEqual(after);
    expect(w.wakes()).toHaveLength(1);
  }
});

test("a canceled task takes no result and wakes nobody", async () => {
  const w = await claimed();
  expect(await w.run(cancelTask, { taskId: w.taskId })).toEqual({ ok: true });
  expect(await w.agent.finish(w.taskId, w.claimId)).toEqual({ ok: false, reason: "closed" });
  expect(w.task(w.taskId).state).toBe("canceled");
  expect(w.wakes()).toHaveLength(0);
});

test("a task Mates fails wakes the mate with the reason, marked as Mates'", async () => {
  const w = await claimed();
  expect(await closeTask(w.b.execution(), w.task(w.taskId), "failed", { reason: "No answer in time" })).toBe(true);
  expect(w.wakes()[0].signal).toMatchObject({ body: "No answer in time", attributes: { state: "failed", from: "casuro" } });
});

test("posting is idempotent, per mate", async () => {
  const w = await world();
  const first = await w.post();
  expect(await w.post()).toEqual(first);
  await w.run(setAgentEnabled, { agentId: w.agent.agentId, enabled: false });
  expect(await w.post()).toEqual(first);
  expect(w.b.tables.mateOutsideTasks).toHaveLength(1);
  const sams = await w.connect("sam");
  const other = await w.post({ mateId: "mates:sam", agentId: sams.agentId });
  expect(other.ok).toBe(true);
  expect(other.taskId).not.toBe(first.taskId);
});

test("a mate can only hand work to its own owner's agent, in the same organization", async () => {
  const w = await world();
  const sams = await w.connect("sam");
  expect(await w.post({ agentId: sams.agentId })).toEqual({ ok: false, reason: "not_allowed" });
  w.b.tables.mateOutsideAgents[0].organizationId = "organizations:other";
  expect(await w.post()).toEqual({ ok: false, reason: "not_allowed" });
  expect(w.b.tables.mateOutsideTasks ?? []).toHaveLength(0);
});

test("a brief and a result over the cap are refused; at the cap they pass", async () => {
  const w = await world();
  expect(await w.post({ brief: "x".repeat(OUTSIDE_LIMITS.BRIEF_MAX + 1) })).toEqual({ ok: false, reason: "too_long" });
  expect(await w.post({ brief: "  " })).toEqual({ ok: false, reason: "empty" });
  const { taskId } = await w.post({ brief: "x".repeat(8000) });
  const { claimId } = await w.agent.claim(taskId);
  expect(await w.agent.finish(taskId, claimId, "y".repeat(16001))).toEqual({ ok: false, reason: "too_long" });
  expect(w.task(taskId).state).toBe("working");
  expect(await w.agent.finish(taskId, claimId, "y".repeat(16000))).toEqual({ ok: true, state: "completed" });
});

test("a malformed taskId, or an id from another table, is not found", async () => {
  const w = await world();
  await w.post();
  for (const id of ["", "nonsense", "mates:pat", "mateOutsideTasks:missing"]) {
    for (const answer of [await w.agent.read(id), await w.agent.claim(id), await w.agent.finish(id, "c")]) {
      expect({ id, answer }).toEqual({ id, answer: { ok: false, reason: "not_found" } });
    }
  }
});

test("for someone suspended the result is saved and the mate is not woken", async () => {
  const w = await claimed();
  w.b.tables.users.forEach((u) => (u.suspendedAt = 1));
  expect(await w.agent.finish(w.taskId, w.claimId)).toEqual({ ok: true, state: "completed" });
  expect(w.task(w.taskId)).toMatchObject({ state: "completed", result: "Done: 42" });
  expect(w.task(w.taskId).returnedAt).toBeUndefined();
  expect(w.wakes()).toHaveLength(0);
});

const SWEEP = "mates/outsideAgents:sweepTasks";

test("a removed mate takes its tasks with it, and only its own", async () => {
  const w = await world();
  for (let i = 0; i < 120; i++) await w.post({ idempotencyKey: `k${i}` });
  const sams = await w.connect("sam");
  const kept = await w.post({ mateId: "mates:sam", agentId: sams.agentId });
  await w.run(remove, { mateId: "mates:pat" });
  await w.b.drain([SWEEP]);
  expect(w.b.tables.mateOutsideTasks.map((t) => t._id)).toEqual([kept.taskId]);
  expect(w.b.tables.mateOutsideAgents).toHaveLength(2);
});

test("a result with no text is refused and the task stays open", async () => {
  const w = await claimed();
  for (const result of ["", " \n"]) await expect(w.agent.finish(w.taskId, w.claimId, result)).rejects.toThrow("A result is required");
  expect(w.task(w.taskId).state).toBe("working");
  expect(w.wakes()).toHaveLength(0);
});

test("a removed agent takes its tasks with it, its token stops, and each waiting mate is told once", async () => {
  const w = await claimed();
  const waiting = await w.post({ idempotencyKey: "k2" });
  const done = await w.post({ idempotencyKey: "k3" });
  await w.run(cancelTask, { taskId: done.taskId });
  await removeAgentFor(w.b.execution(), w.agent.agentId);
  expect(w.wakes().map((row) => row.signal.attributes.taskId).sort()).toEqual([w.taskId, waiting.taskId].sort());
  for (const row of w.wakes()) {
    expect(row.signal).toMatchObject({
      body: "The agent was removed before it finished.",
      attributes: { state: "failed", agentName: "Grok", from: "casuro" },
    });
  }
  expect(await w.agent.read(w.taskId)).toEqual({ ok: false, reason: "unknown_token" });
  await w.b.drain([SWEEP]);
  expect(w.b.tables.mateOutsideTasks).toHaveLength(0);
});

test("deleting an account takes its agents and tasks: leaving a team, and with an organization of its own", async () => {
  const w = await claimed();
  const sams = await w.connect("sam");
  const kept = await w.post({ mateId: "mates:sam", agentId: sams.agentId });
  await w.run(deleteByClerkId, { clerkId: "clerk-pat" });
  await w.b.drain([SWEEP]);
  expect(w.b.tables.mateOutsideAgents.map((a) => a._id)).toEqual([sams.agentId]);
  expect(w.b.tables.mateOutsideTasks.map((t) => t._id)).toEqual([kept.taskId]);
  // Sam is now alone in Acme, so the organization goes with them.
  await w.run(deleteByClerkId, { clerkId: "clerk-sam" });
  await w.b.drain([SWEEP, "core/users/deletion:purgeStep"]);
  expect(w.b.tables.mateOutsideAgents).toHaveLength(0);
  expect(w.b.tables.mateOutsideTasks).toHaveLength(0);
});
