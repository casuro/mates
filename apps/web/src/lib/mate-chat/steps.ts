// One step an agent took, as Flue records it (apps/agents/flue/src/steps.ts)
// and /api/flue/mates/<mateId>/steps returns it. Shared with the iPhone app
// (README.md in this folder).

export interface RunStep {
  id: string;
  /** The sub-agent this step ran inside; null for the lead. For a task row, its own id. */
  taskId: string | null;
  kind: "task" | "tool";
  name: string;
  label: string;
  /** The lead's tool call that launched this task, or this tool call's own id. */
  toolCallId: string | null;
  startedAt: string;
  endedAt: string | null;
  isError: boolean;
  summary: string | null;
}
