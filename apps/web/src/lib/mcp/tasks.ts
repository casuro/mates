import { ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { fromJsonSchema, type AuthInfo, type CallToolResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import type { api } from "../../../convex/_generated/api";
import { serverSecret } from "../../../convex/lib/serverSecret";
import { PRODUCT_NAME } from "@/lib/site";

// The three tools every outside agent gets (docs/mcp-server.md, "Outside
// agents"), shared by its two doors: /mcp/agents (outside.ts), opened by an
// agent's own token, and /mcp/dots (dots.ts), opened by a person's sign-in.
// A door says who is calling and how that caller's tasks are reached; no
// argument an agent chooses can name another one.

/** The longest result an agent may hand in; Convex holds the same line. */
const RESULT_MAX = 16_000;

type Reason = "unknown_token" | "not_connected" | "switched_off" | "not_found" | "taken" | "wrong_claim" | "closed" | "too_long" | "empty";
export type Outcome = "completed" | "rejected" | "failed";

/** Also what a refused subscription says (dots.ts). */
export const DOTS_OFF = `Dots is switched off in ${PRODUCT_NAME}. Turn it on in Settings > Agents.`;

/** Each refusal as the agent reads it: what happened, and what to do now. */
const REFUSED: Record<Reason, string> = {
  unknown_token: `This connection no longer works. Ask the person who set it up to reconnect you in ${PRODUCT_NAME}.`,
  not_connected: `Dots is not connected in ${PRODUCT_NAME}. Ask the person to connect it there, under Settings > Agents, then try again.`,
  switched_off: DOTS_OFF,
  not_found: "There is no such task for you. Call read_task without a task_id to get the oldest one waiting.",
  taken: "This task has already been claimed. Do not work on it unless you hold its claim_id.",
  wrong_claim: "That claim_id does not hold this task. Use the one claim_task returned for it.",
  closed: "This task is closed and takes no more changes. Stop working on it.",
  too_long: `The result is too long: at most ${RESULT_MAX} characters. Shorten it and call finish_task again.`,
  empty: "The result is empty. Say what you found or did, or why it was not done, and call finish_task again.",
};

export function convex(): ConvexHttpClient {
  return new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
}

export function secret(): string {
  const value = serverSecret();
  if (!value) throw new Error("FLUE_AGENT_SECRET is not configured");
  return value;
}

type Refusal<R> = { ok: false; reason: R };
type Accepted<T> = Extract<T, { ok: true }>;
type Agents = typeof api.mates.outsideAgents;

/** One caller's tasks, as its door reaches them in Convex. */
export type CallerTasks = {
  read(taskId?: string): Promise<Accepted<FunctionReturnType<Agents["readTask"]>> | Refusal<Reason>>;
  claim(taskId: string): Promise<Accepted<FunctionReturnType<Agents["claimTask"]>> | Refusal<Reason>>;
  finish(done: { taskId: string; claimId: string; outcome: Outcome; result: string }): Promise<Accepted<FunctionReturnType<Agents["finishTask"]>> | Refusal<Reason>>;
};

export type TaskDoor = {
  /** What its log lines start with. */
  tag: string;
  /** Who a verified request is from: `label` for the log, and their tasks. Throws when it carries nobody. */
  caller(auth: AuthInfo | undefined): { label: string; tasks: CallerTasks };
};

/**
 * Runs one tool call and writes its one log line: tool, caller, outcome,
 * never the brief, the result or the token.
 */
async function call(
  door: TaskDoor,
  tool: string,
  ctx: ServerContext,
  run: (tasks: CallerTasks) => Promise<{ refused: Reason } | { outcome: string; text: string; facts: Record<string, unknown> }>,
): Promise<CallToolResult> {
  const started = Date.now();
  const { label, tasks } = door.caller(ctx.http?.authInfo);
  const log = (outcome: string) =>
    // eslint-disable-next-line no-console -- the one audit line per tool call (docs/mcp-server.md)
    console.log(`[${door.tag}] ${tool} ${label} ${outcome} ${Date.now() - started}ms`);
  try {
    const done = await run(tasks);
    if ("refused" in done) {
      log(`refused:${done.refused}`);
      return { isError: true, content: [{ type: "text", text: REFUSED[done.refused] }] };
    }
    log(done.outcome);
    return { content: [{ type: "text", text: done.text }], structuredContent: done.facts };
  } catch (error) {
    log("error");
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log
    console.error(`[${door.tag}] ${tool} failed`, error instanceof Error ? error.name : "unknown");
    return { isError: true, content: [{ type: "text", text: `Something went wrong in ${PRODUCT_NAME}. Try again in a moment.` }] };
  }
}

const taskId = { type: "string", minLength: 1, maxLength: 100, description: "The task's id, from read_task or from what woke you, if anything did." } as const;

export function registerTaskTools(server: McpServer, door: TaskDoor): void {
  server.registerTool(
    "read_task",
    {
      title: "Read a task",
      description: "Read one task given to you, or without task_id the oldest one waiting. Reading does not take it: call claim_task before you start.",
      inputSchema: fromJsonSchema<{ task_id?: string }>({ type: "object", properties: { task_id: taskId }, additionalProperties: false }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) =>
      call(door, "read_task", ctx, async (tasks) => {
        const read = await tasks.read(args.task_id);
        if (!read.ok) return { refused: read.reason };
        const { task } = read;
        if (!task) return { outcome: "none", text: "No task is waiting for you.", facts: { task: null } };
        const facts = {
          task_id: task.taskId,
          state: task.state,
          brief: task.brief,
          created_at: new Date(task.createdAt).toISOString(),
          ...(task.dueAt ? { due_at: new Date(task.dueAt).toISOString() } : {}),
        };
        const next = task.state === "submitted" ? "\n\nCall claim_task with this task_id before you start." : "";
        return {
          outcome: "ok",
          text: `Task ${facts.task_id} (${facts.state}${facts.due_at ? `, due ${facts.due_at}` : ""}):\n\n${facts.brief}${next}`,
          facts: { task: facts },
        };
      }),
  );

  server.registerTool(
    "claim_task",
    {
      title: "Claim a task",
      description: "Take a waiting task before working on it. Returns the claim_id that finish_task needs; refused when it is already claimed or closed.",
      inputSchema: fromJsonSchema<{ task_id: string }>({ type: "object", properties: { task_id: taskId }, required: ["task_id"], additionalProperties: false }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args, ctx) =>
      call(door, "claim_task", ctx, async (tasks) => {
        const claimed = await tasks.claim(args.task_id);
        if (!claimed.ok) return { refused: claimed.reason };
        return {
          outcome: "ok",
          text: `The task is yours. When the work is done, call finish_task with task_id "${args.task_id}" and claim_id "${claimed.claimId}".`,
          facts: { task_id: args.task_id, claim_id: claimed.claimId },
        };
      }),
  );

  server.registerTool(
    "finish_task",
    {
      title: "Finish a task",
      description:
        "Hand in a task you claimed: completed with the result, or rejected or failed with the reason. It closes the task for good and goes to the mate that gave it. Sending the same result again is safe.",
      inputSchema: fromJsonSchema<{ task_id: string; claim_id: string; outcome: Outcome; result: string }>({
        type: "object",
        properties: {
          task_id: taskId,
          claim_id: { type: "string", minLength: 1, maxLength: 100, description: "The id claim_task returned." },
          outcome: { type: "string", enum: ["completed", "rejected", "failed"], description: "completed: done. rejected: you will not do it. failed: you tried and could not." },
          result: { type: "string", minLength: 1, maxLength: RESULT_MAX, description: "What you found or did, in full, or why it was not done." },
        },
        required: ["task_id", "claim_id", "outcome", "result"],
        additionalProperties: false,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args, ctx) =>
      call(door, "finish_task", ctx, async (tasks) => {
        if (!args.result.trim()) return { refused: "empty" };
        const finished = await tasks.finish({ taskId: args.task_id, claimId: args.claim_id, outcome: args.outcome, result: args.result });
        if (!finished.ok) return { refused: finished.reason };
        return { outcome: finished.state, text: "Handed in. Nothing more to do on this task.", facts: { task_id: args.task_id, state: finished.state } };
      }),
  );
}
