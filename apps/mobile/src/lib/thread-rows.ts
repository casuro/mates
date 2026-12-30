import {
  MATE_TOOL_LABELS,
  isMateTool,
  mateToolDetail,
  type RunPartData,
  type ThreadMessage,
  type ThreadPart,
} from "./mate-chat";
import { appCardPlaces, askedForGitHub } from "../../../web/src/lib/mate-chat/app-cards";

// The projected thread (lib/mate-chat) as the rows the phone's list draws.
// A reply's answer is its text; everything the mate did to get there - tool
// calls and reasoning - folds into one line of work per stretch, opened on
// tap. An app the mate dealt with is a card under the last reply that did,
// as on the web. Pure, so tests/mobile-thread-rows.test.mjs can check it.

export type WorkStep =
  | { kind: "tool"; id: string; tool: string; label: string; detail: string; state: "running" | "done" | "failed" }
  | { kind: "thought"; id: string; text: string };

export type ThreadRow =
  | { kind: "time"; id: string; at: number }
  | { kind: "on"; id: string; device: string; side: "user" | "mate" }
  | { kind: "user"; id: string; text: string; images: string[] }
  | { kind: "answer"; id: string; text: string }
  | { kind: "work"; id: string; steps: WorkStep[]; running: boolean }
  | { kind: "helper"; id: string; name: string; state: "running" | "done" | "failed" }
  | { kind: "run"; id: string; helpers: number; running: boolean }
  | { kind: "app"; id: string; appId: string; github: boolean };

/**
 * What a tool with no words of its own is called: "web_search" -> "Web
 * search". A plugin's tool carries its plumbing in its name
 * ("mcp_google_calendar_update_event"); the "mcp" is dropped.
 */
function humanize(toolName: string): string {
  const words = toolName
    .replace(/^mcp[_-]+/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Working";
}

type ToolCall = Extract<ThreadPart, { type: "tool-call" }>;

function toolState(part: ToolCall): "running" | "done" | "failed" {
  if (part.isError) return "failed";
  return part.result === undefined ? "running" : "done";
}

function toolStep(part: ToolCall, id: string): WorkStep {
  const state = toolState(part);
  const words = isMateTool(part.toolName)
    ? MATE_TOOL_LABELS[part.toolName]
    : { running: humanize(part.toolName), done: humanize(part.toolName) };
  const args = (part.args ?? {}) as Record<string, unknown>;
  return {
    kind: "tool",
    id,
    tool: part.toolName,
    label: state === "running" ? `${words.running}…` : state === "failed" ? `${words.done} - failed` : words.done,
    detail: mateToolDetail(part.toolName, args),
    state,
  };
}

/** Who a delegate task went to: the helper's label, or the agent's name. */
function helperName(part: ToolCall): string {
  const args = (part.args ?? {}) as Record<string, unknown>;
  for (const key of ["description", "label", "agent"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "Helper";
}

/** A message this long after the last divider gets one of its own. */
const TIME_GAP_MS = 30 * 60_000;

/**
 * The rows for a projected thread. `sentAt` is when each of the owner's
 * messages was sent, by message id (the projection does not carry times):
 * a message a while after the one before it is headed by a time divider,
 * as a messaging app does. `macs` is the Mac a message was said on, by
 * message id: a run of them on one Mac is headed by its name.
 */
export function threadRows(
  list: readonly ThreadMessage[],
  sentAt?: ReadonlyMap<string, number>,
  macs?: ReadonlyMap<string, string>,
): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const cards = appCardPlaces(list as Parameters<typeof appCardPlaces>[0]);
  let dividerAt = Number.NEGATIVE_INFINITY;
  let device: string | undefined;
  list.forEach((message, index) => {
    const id = message.id ?? `m${index}`;
    const parts: readonly ThreadPart[] =
      typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;

    // A reply's id is its message's, with the segment it is.
    const mac = macs?.get(id) ?? macs?.get(id.replace(/-lead-\d+$/, ""));
    const headed = mac === undefined || mac === device;
    device = mac;
    const headMac = () => {
      if (!headed && mac) rows.push({ kind: "on", id: `${id}-on`, device: mac, side: message.role === "user" ? "user" : "mate" });
    };

    if (message.role === "user") {
      const text = parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n").trim();
      const images = parts.flatMap((p) => (p.type === "image" ? [p.image] : []));
      if (!text && !images.length) return;
      const at = sentAt?.get(id);
      if (at !== undefined && at - dividerAt >= TIME_GAP_MS) {
        dividerAt = at;
        rows.push({ kind: "time", id: `${id}-time`, at });
      }
      headMac();
      rows.push({ kind: "user", id, text, images });
      return;
    }

    headMac();
    let work: WorkStep[] = [];
    let segment = 0;
    const flushWork = () => {
      if (!work.length) return;
      rows.push({
        kind: "work",
        id: `${id}-work-${segment++}`,
        steps: work,
        running: work.some((step) => step.kind === "tool" && step.state === "running"),
      });
      work = [];
    };
    parts.forEach((part, at) => {
      if (part.type === "text") {
        if (!part.text.trim()) return;
        flushWork();
        rows.push({ kind: "answer", id: `${id}-text-${at}`, text: part.text });
      } else if (part.type === "reasoning") {
        if (part.text.trim()) work.push({ kind: "thought", id: `${id}-thought-${at}`, text: part.text });
      } else if (part.type === "tool-call") {
        if (part.toolName === "task") {
          flushWork();
          rows.push({ kind: "helper", id: `${id}-helper-${at}`, name: helperName(part), state: toolState(part) });
        } else {
          work.push(toolStep(part, part.toolCallId ?? `${id}-tool-${at}`));
        }
      } else if (part.type === "data-run") {
        flushWork();
        const run = part.data as RunPartData;
        rows.push({ kind: "run", id: `${id}-run`, helpers: run.taskCallIds.length, running: run.running });
      }
      // data-agent is the badge: a 1:1 chat with one mate needs no name on
      // every reply.
    });
    flushWork();
    const apps = cards.get(index);
    if (apps) {
      const github = askedForGitHub(parts as Parameters<typeof askedForGitHub>[0]);
      // Named after the app alone: a card that moves down to a newer reply stays the same card.
      for (const appId of apps) rows.push({ kind: "app", id: `app-${appId}`, appId, github });
    }
  });
  return rows;
}

/** A stretch of work in a line: its newest step, and how many there were. */
export function workSummary(steps: readonly WorkStep[]): { label: string; detail: string; count: number } {
  const tools = steps.filter((step): step is Extract<WorkStep, { kind: "tool" }> => step.kind === "tool");
  const last = tools[tools.length - 1];
  if (!last) return { label: "Thought it through", detail: "", count: 0 };
  return { label: last.label, detail: last.detail, count: tools.length };
}
