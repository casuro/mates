import type { AgentLane, ToolKind } from "../components/kokonutui/ai-agent-lanes";
import type { RunStep } from "./mate-chat/steps";

// An agent's recorded steps (apps/agents/flue/src/steps.ts) as Agent Lanes:
// one lane for the lead, one per helper it launched in a turn.
// Pure, so tests/run-lanes.test.mjs can check it.
// Works for any agent: a tool maps onto a kind of bar by its name, and the
// model's own time between tool calls reads as thinking.

export type { RunStep } from "./mate-chat/steps";

const KIND: Record<string, ToolKind> = {
  web_search: "search",
  web_fetch: "read",
  read: "read",
  grep: "read",
  glob: "read",
  browser_look: "read",
  browser_wait: "read",
  recent_calls: "read",
  clock: "read",
  find_tools: "search",
  activate_skill: "read",
  read_skill_resource: "read",
};

/** The kind of bar a tool draws: looking something up, reading, or doing something. */
export const kindOf = (tool: string): ToolKind => KIND[tool] ?? (/_(search|find|list)(_|$)/.test(tool) ? "search" : /_(read|get|fetch)(_|$)/.test(tool) ? "read" : "act");

/** Gaps shorter than this between two steps are not drawn as thinking. */
const GAP = 0.3;

/**
 * The lanes for one turn: the helpers its task calls launched, and the
 * lead's own tool calls in it. While the turn is `running`, `nowMs` is the
 * clock for steps still going; once it is over the run ends with its last
 * recorded step, so a step that never ended (a turn that was stopped) ends
 * there too. `leadName` is who the lead is. Null when the turn launched no
 * helpers that were recorded.
 */
export function lanesForTurn(
  steps: readonly RunStep[],
  turn: { taskCallIds: readonly string[]; leadCallIds: readonly string[]; running: boolean },
  nowMs: number,
  leadName = "Lead",
): RunLanes | null {
  const tasks = steps.filter((step) => step.kind === "task" && step.toolCallId && turn.taskCallIds.includes(step.toolCallId));
  if (!tasks.length) return null;
  const lead = steps.filter((step) => step.kind === "tool" && !step.taskId && step.toolCallId && turn.leadCallIds.includes(step.toolCallId));
  const inTask = (task: RunStep) => steps.filter((step) => step.kind === "tool" && step.taskId === task.taskId);
  const all = [...lead, ...tasks, ...tasks.flatMap(inTask)];
  const t0 = Math.min(...all.map((step) => Date.parse(step.startedAt)));
  // The run's clock: now while it runs, else the last moment anything was recorded.
  const clockMs = turn.running ? nowMs : Math.max(...all.map((step) => Date.parse(step.endedAt ?? step.startedAt)));
  const at = (iso: string | null) => ((iso ? Date.parse(iso) : clockMs) - t0) / 1000;
  const bar = (step: RunStep) => ({ tool: kindOf(step.name), label: step.label, start: at(step.startedAt), end: Math.max(at(step.startedAt) + 0.05, at(step.endedAt)) });

  // Where the run stands: its last recorded moment, or now while the lead is still at it.
  const end = Math.max(...all.map((step) => at(step.endedAt)), turn.running ? at(null) : 0);
  const span = (task: RunStep) => ({ start: at(task.startedAt), end: at(task.endedAt) });

  // A helper's lane: its own tool calls, with its model's time between them
  // as thinking, from when it was handed the task to when it handed its
  // answer back.
  const helperLane = (task: RunStep): AgentLane => {
    const { start, end: stop } = span(task);
    const summary = task.summary ?? undefined;
    // Still at work: only in a turn that is, and only until its answer is in.
    const running = turn.running && !task.endedAt ? { running: true } : {};
    const own = inTask(task).map(bar).sort((a, b) => a.start - b.start);
    if (!own.length) return { id: task.id, name: task.label, summary, ...running, steps: [{ tool: "think", label: "Working", start, end: Math.max(start + 0.05, stop) }] };
    const laneSteps: AgentLane["steps"] = [];
    let cursor = start;
    for (const step of own) {
      if (step.start - cursor > GAP) laneSteps.push({ tool: "think", label: laneSteps.length ? "Think" : "Read the briefing", start: cursor, end: step.start });
      laneSteps.push(step);
      cursor = Math.max(cursor, step.end);
    }
    if (stop - cursor > GAP) laneSteps.push({ tool: task.endedAt ? "write" : "think", label: task.endedAt ? "Write up" : "Think", start: cursor, end: stop });
    return { id: task.id, name: task.label, summary, ...running, steps: laneSteps };
  };

  // The lead's lane: its own tool calls, and its model's time as thinking
  // whenever no helper is running for it. What a stretch of thinking led to
  // names it: handing out tasks, or weighing what came back.
  const leadBars = lead.map(bar).sort((a, b) => a.start - b.start);
  const busy = tasks.map(span).sort((a, b) => a.start - b.start);
  const idle: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const interval of busy) {
    if (interval.start - cursor > GAP) idle.push({ start: cursor, end: interval.start });
    cursor = Math.max(cursor, interval.end);
  }
  if (end - cursor > GAP) idle.push({ start: cursor, end });
  const launchedAt = (time: number) => tasks.filter((task) => Math.abs(at(task.startedAt) - time) < 0.5).length;
  const leadSteps: AgentLane["steps"] = [...leadBars];
  for (const stretch of idle) {
    // The lead's own tool calls inside this stretch split it.
    const inside = leadBars.filter((step) => step.start >= stretch.start - 0.01 && step.start < stretch.end);
    let from = stretch.start;
    for (const piece of [...inside.map((step) => ({ at: step.start, until: step.end })), { at: stretch.end, until: stretch.end }]) {
      if (piece.at - from > GAP) {
        const launches = launchedAt(piece.at);
        // The stretch still open: the lead is at it right now.
        const open = turn.running && piece.at >= end - 0.01;
        const label = launches
          ? `Hand out ${launches} ${launches === 1 ? "task" : "tasks"}`
          : open
            ? "Thinking"
            : from >= busy[0].start
              ? "Weigh what came back"
              : "Think";
        leadSteps.push({ tool: "think", label, start: from, end: piece.at });
      }
      from = Math.max(from, piece.until);
    }
  }
  leadSteps.sort((a, b) => a.start - b.start);

  return {
    lanes: [{ id: "lead", name: leadName, steps: leadSteps }, ...tasks.map(helperLane)],
    elapsed: Math.max(0, at(null)),
    counts: countWork([...lead, ...tasks.flatMap(inTask)].map((step) => step.name)),
  };
}

/** What a run did, counted by what each tool is, for its one-line summary. */
export interface WorkCounts {
  searches: number;
  /** Web pages opened (web_fetch, the browser). */
  pages: number;
  /** Files of the project read or searched (read, grep, glob). */
  files: number;
}

const PAGE_TOOLS = new Set(["web_fetch", "browser_open", "browser_look"]);
const FILE_TOOLS = new Set(["read", "grep", "glob"]);

export function countWork(names: readonly string[]): WorkCounts {
  return {
    searches: names.filter((name) => !FILE_TOOLS.has(name) && kindOf(name) === "search").length,
    pages: names.filter((name) => PAGE_TOOLS.has(name)).length,
    files: names.filter((name) => FILE_TOOLS.has(name)).length,
  };
}

export interface RunLanes {
  lanes: AgentLane[];
  elapsed: number;
  counts: WorkCounts;
}

/**
 * A run in a line: how long, how many agents it launched, and what they
 * looked at - searches, web pages, files - each only when there was some.
 */
export function runFacts(
  run: RunLanes,
  running: boolean,
  // What the agents the lead launched are called: a mate's are its helpers.
  agents: { one: string; many: string } = { one: "helper", many: "helpers" },
): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const took = `${Math.floor(run.elapsed / 60)}:${String(Math.floor(run.elapsed % 60)).padStart(2, "0")}`;
  const { searches, pages, files } = run.counts;
  return [
    running ? `Working ${took}` : `Done in ${took}`,
    plural(run.lanes.length - 1, agents.one, agents.many),
    ...(searches ? [plural(searches, "search", "searches")] : []),
    ...(pages ? [plural(pages, "page", "pages")] : []),
    ...(files ? [plural(files, "file", "files")] : []),
  ].join(" · ");
}
