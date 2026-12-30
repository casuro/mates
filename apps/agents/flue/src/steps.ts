// What each agent did, step by step, for the lanes its owner watches:
// the lead's tool calls and every sub-agent (task)
// it launched, each with its own tool calls, with start and end times.
//
// Flue keeps a sub-agent's work out of the conversation stream: only its
// final answer returns to the parent. So the runtime's own event stream is
// recorded here, for any agent, whatever it delegates. Rows live in this
// app's Postgres (the one the conversations are in), or in memory in local
// development where there is none. The web app reads them through its
// proxy (GET /runs/:instanceId/steps), never the browser directly.
//
// Not Convex: a mate makes a tool call every few seconds on every turn, and
// these rows are telemetry for a chart, not records anything bills or
// decides on. They are kept for STEP_DAYS and then dropped.

import { observe, type FlueObservation } from "@flue/runtime";
import { Pool } from "pg";
import { createCorrelator } from "./correlate";
import { clip, firstLine, stepLabel } from "./step-label";

export interface Step {
  id: string;
  instanceId: string;
  /** The sub-agent this step ran inside; null for the lead. For a task row, its own id. */
  taskId: string | null;
  kind: "task" | "tool";
  /** A task's agent name ("helper"), or a tool's name ("web_search"). */
  name: string;
  /** What it was about: a task's briefing, a search's query, a page's address. */
  label: string;
  /** The lead's tool call that launched this task, or this tool call's own id. */
  toolCallId: string | null;
  startedAt: string;
  endedAt: string | null;
  isError: boolean;
  /** A task's short result, the line it handed back. */
  summary: string | null;
}

/** How long steps are kept. */
const STEP_DAYS = 30;
const MEMORY_LIMIT = 5000;
/** The most steps one read returns: the latest, which is what a chat still shows. */
const READ_LIMIT = 4000;

const memory = new Map<string, Step>();
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 2 }) : null;

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!pool) return Promise.resolve();
  ready ??= pool
    .query(
      `CREATE TABLE IF NOT EXISTS casuro_agent_steps (
        id text PRIMARY KEY, instance_id text NOT NULL, task_id text, kind text NOT NULL, name text NOT NULL, label text NOT NULL,
        tool_call_id text, started_at timestamptz NOT NULL, ended_at timestamptz, is_error boolean NOT NULL DEFAULT false, summary text)`,
    )
    .then(() => pool.query("CREATE INDEX IF NOT EXISTS casuro_agent_steps_instance_idx ON casuro_agent_steps (instance_id, started_at)"))
    // Old steps go as the app starts: a deploy a week is far more often than the table needs.
    .then(() => pool.query(`DELETE FROM casuro_agent_steps WHERE started_at < now() - interval '${STEP_DAYS} days'`))
    .then(() => undefined);
  return ready;
}

async function start(step: Step): Promise<void> {
  if (!pool) {
    if (memory.size >= MEMORY_LIMIT) memory.delete(memory.keys().next().value!);
    memory.set(step.id, step);
    return;
  }
  await ensureTable();
  await pool.query(
    `INSERT INTO casuro_agent_steps (id, instance_id, task_id, kind, name, label, tool_call_id, started_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
    [step.id, step.instanceId, step.taskId, step.kind, step.name, step.label, step.toolCallId, step.startedAt],
  );
}

/**
 * Ends a step. `durationMs` is how long it really ran: a model's tool calls
 * are published as done when their whole batch commits, which for calls run
 * side by side is when the slowest finished, so the event's own time would
 * draw them all ending together.
 */
async function end(id: string, endedAt: string, durationMs: number | undefined, isError: boolean, summary: string | null): Promise<void> {
  if (!pool) {
    const step = memory.get(id);
    if (step) {
      const stop = durationMs === undefined ? endedAt : new Date(Date.parse(step.startedAt) + durationMs).toISOString();
      Object.assign(step, { endedAt: stop, isError, summary: summary ?? step.summary });
    }
    return;
  }
  await ensureTable();
  await pool.query(
    `UPDATE casuro_agent_steps SET ended_at = CASE WHEN $3::double precision IS NULL THEN $2::timestamptz ELSE started_at + ($3::double precision * interval '1 millisecond') END,
       is_error = $4, summary = coalesce($5, summary) WHERE id = $1`,
    [id, endedAt, durationMs ?? null, isError, summary],
  );
}

/** Forgets the steps held in memory of one instance; those in Postgres go with the conversation (chat-delete.ts). */
export function dropHeldSteps(instanceId: string): void {
  for (const [id, step] of memory) if (step.instanceId === instanceId) memory.delete(id);
}

/** The steps one agent instance took, its sub-agents' included, oldest first. */
export async function stepsFor(instanceId: string): Promise<Step[]> {
  if (!pool) {
    return [...memory.values()].filter((step) => step.instanceId === instanceId).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT id, instance_id, task_id, kind, name, label, tool_call_id, started_at, ended_at, is_error, summary
       FROM casuro_agent_steps WHERE instance_id = $1 ORDER BY started_at DESC LIMIT ${READ_LIMIT}
     ) latest ORDER BY started_at`,
    [instanceId],
  );
  return rows.map((row) => ({
    id: row.id,
    instanceId: row.instance_id,
    taskId: row.task_id,
    kind: row.kind,
    name: row.name,
    label: row.label,
    toolCallId: row.tool_call_id,
    startedAt: new Date(row.started_at).toISOString(),
    endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
    isError: row.is_error,
    summary: row.summary,
  }));
}

const record = (work: Promise<unknown>) => {
  work.catch((error) => console.error("[steps] could not record:", error instanceof Error ? error.message : error));
};

type Live = FlueObservation & { toolCallId?: string; args?: unknown; durationMs?: number; prompt?: string; agent?: string; result?: unknown; isError?: boolean; toolName?: string };

/**
 * One runtime event, recorded if it bounds a step. Exported for the tests;
 * `instanceId` is the instance the event was traced to.
 */
export function recordEvent(event: FlueObservation, instanceId: string): void {
  const live = event as Live;
  if (event.type === "task_start" && live.taskId) {
    record(
      start({
        id: `task:${live.taskId}`,
        instanceId,
        taskId: live.taskId,
        kind: "task",
        name: live.agent ?? "helper",
        label: clip(firstLine(live.prompt ?? ""), 160) || "Helper",
        toolCallId: live.toolCallId ?? null,
        startedAt: event.timestamp,
        endedAt: null,
        isError: false,
        summary: null,
      }),
    );
  } else if (event.type === "task" && live.taskId) {
    const result = typeof live.result === "string" ? clip(firstLine(live.result), 200) : null;
    record(end(`task:${live.taskId}`, event.timestamp, live.durationMs, live.isError === true, result));
  } else if (event.type === "tool_start" && live.toolName && live.toolName !== "task" && live.toolCallId) {
    record(
      start({
        id: `tool:${live.toolCallId}`,
        instanceId,
        taskId: live.taskId ?? null,
        kind: "tool",
        name: live.toolName,
        label: stepLabel(live.toolName, live.args),
        toolCallId: live.toolCallId,
        startedAt: event.timestamp,
        endedAt: null,
        isError: false,
        summary: null,
      }),
    );
  } else if (event.type === "tool" && live.toolName !== "task" && live.toolCallId) {
    record(end(`tool:${live.toolCallId}`, event.timestamp, live.durationMs, live.isError === true, null));
  }
}

/** Recorded for every agent in this process, from startup. */
export function recordSteps(): () => void {
  // Its own correlator: which instance a sub-agent's events belong to is
  // traced through unique ids only (./correlate.ts).
  const correlator = createCorrelator();
  return observe((event) => {
    const instanceId = correlator.resolveInstance(event);
    if (instanceId) recordEvent(event, instanceId);
  });
}
