import type { FlueConversationMessage } from "@flue/react";
import type { ThreadMessageLike } from "@assistant-ui/react";
import { appOfToolCall } from "./app-cards";
import { macOf } from "./mac-items";

// A Flue conversation projected into thread messages where every agent's
// work sits under its own badge: the lead's reasoning, text and tool calls,
// and each delegate task as its own message. Pure, and shared with the
// iPhone app (README.md in this folder), so it draws no component: the web
// renders these parts with assistant-ui, the phone with its own views.

export interface AgentBadgeData {
  agent: string;
  working?: boolean;
  model?: string;
  /** What to call the model in the badge when the id's own name is not the one to show (a mate on Auto-mate). */
  modelName?: string;
  /** What a working agent is doing right now, for the mascot: thinking, running a tool, or writing its reply. */
  moment?: AgentMoment;
  icon?: string;
  color?: string;
  /** When the message was sent, already worded, for the one-line header. */
  time?: string;
}

export type AgentMoment = "thinking" | "acting" | "replying";

export interface ProjectTranscriptOptions {
  // The orchestrating agent's key (its text and reasoning sit under its badge).
  leadKey: string;
  // Badge payload for an agent; `working` is set for a delegate still
  // running, and `message` is the assistant message the segment comes from
  // (its metadata can say which model actually answered).
  dataFor: (
    agentKey: string,
    extra: { working?: boolean; message: FlueConversationMessage }
  ) => AgentBadgeData;
  // Keep the lead's own tool calls (file edits, commands, ...) as tool-call
  // parts under its badge. A thread may hide them as plumbing; the builder
  // shows them as its activity.
  includeToolCalls?: boolean;
  // Drop "diagnostic" messages as well as "hidden" ones.
  visibleOnly?: boolean;
  // The conversation is mid-turn: the lead's segments of the newest
  // assistant message carry `working`, so its badge animates.
  leadWorking?: boolean;
  // Name of the data part in which the agent lists the messages that joined
  // its running reply (`data-<name>` with `{ joined: [{ text, after }] }`:
  // each message's opening and the tool call it followed). Flue lists such a
  // message after the whole reply; it is shown where it was read instead.
  deliveryPart?: string;
  // The surface hides the agent's work (reasoning and tool calls), so the
  // part of a reply before a joined message that holds nothing but work
  // would be an empty block; it is dropped instead.
  workHidden?: boolean;
  // A reply's delegate tasks are one piece of work, drawn together (a
  // mate's helpers as lanes): one `data-run` part
  // where the reply launched its first task, naming the reply's task calls
  // and the lead's own tool calls (RunPartData). With the work hidden it
  // stands in place of the task cards; otherwise it sits above them.
  runs?: boolean;
}

/** What a message said on a Mac carries as `metadata.custom` (./mac-items.ts). */
export interface MacMessageData {
  mac: string;
  /** The first of a run said there: "On <mac>" stands above it. */
  opensRun: boolean;
  /** It cannot be edited or tried again. */
  fixed: true;
  /** The mate had prepared its copy to share. */
  share?: true;
}

/** What a `data-run` part carries: the tool calls of one reply, by who made them. */
export interface RunPartData {
  /** The reply's `task` calls, each a delegate it launched. */
  taskCallIds: string[];
  /** The lead's own tool calls in the reply. */
  leadCallIds: string[];
  /** The reply is still being worked on. */
  running: boolean;
}

// The agent key of the builder's app builders (apps/agents/flue src/app-builds.ts).
const APP_BUILDER_KEY = "app-builder";

function appBriefings(input: unknown): { app: string; briefing: string }[] {
  const apps = (input as { apps?: unknown } | undefined)?.apps;
  if (!Array.isArray(apps)) return [];
  return apps.flatMap((a) =>
    a && typeof a.app === "string"
      ? [{ app: a.app, briefing: typeof a.briefing === "string" ? a.briefing : "" }]
      : [],
  );
}

function appReports(output: unknown): Map<string, { ok: boolean; report: string }> {
  let value = output;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return new Map();
    }
  }
  const apps = (value as { apps?: unknown } | undefined)?.apps;
  const map = new Map<string, { ok: boolean; report: string }>();
  if (!Array.isArray(apps)) return map;
  for (const a of apps) {
    if (a && typeof a.app === "string") {
      map.set(a.app, { ok: a.ok !== false, report: typeof a.report === "string" ? a.report : "" });
    }
  }
  return map;
}

/**
 * Where messages that joined a running reply belong inside it. Flue folds a
 * whole reply into one assistant message and lists a message that joined it
 * mid-run after the reply. The agent's delivery part (see
 * ProjectTranscriptOptions.deliveryPart) lists each joined message's opening
 * and the tool call it followed; the message is shown after that call's part.
 * Returns, per reply, the part index each message follows, and the messages
 * placed so (the transcript loop skips them where Flue lists them).
 */
function placeJoinedMessages(
  transcript: FlueConversationMessage[],
  deliveryPart: string | undefined,
  isUserMessage: (message: FlueConversationMessage) => boolean,
): { at: Map<string, Map<number, FlueConversationMessage[]>>; placed: Set<string> } {
  const at = new Map<string, Map<number, FlueConversationMessage[]>>();
  const placed = new Set<string>();
  if (!deliveryPart) return { at, placed };
  const type = `data-${deliveryPart}`;
  const textOf = (message: FlueConversationMessage) =>
    message.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");
  transcript.forEach((message, i) => {
    if (message.role !== "assistant") return;
    // The part is updated in place, so the last write holds the whole list.
    const marker = message.parts.findLast((p) => p.type === type) as { data?: unknown } | undefined;
    const joined = (marker?.data as { joined?: unknown } | undefined)?.joined;
    if (!Array.isArray(joined) || joined.length === 0) return;
    const after: FlueConversationMessage[] = [];
    for (const next of transcript.slice(i + 1)) {
      if (macOf(next) !== null) continue;
      if (next.role === "assistant") break;
      if (isUserMessage(next)) after.push(next);
    }
    const slots = new Map<number, FlueConversationMessage[]>();
    for (const entry of joined as { text?: unknown; after?: unknown }[]) {
      if (typeof entry?.text !== "string" || typeof entry.after !== "string") continue;
      const anchor = message.parts.findIndex(
        (p) => p.type === "dynamic-tool" && p.toolCallId === entry.after,
      );
      const match = after.find((m) => !placed.has(m.id) && textOf(m).startsWith(entry.text as string));
      if (anchor < 0 || !match) continue;
      placed.add(match.id);
      slots.set(anchor, [...(slots.get(anchor) ?? []), match]);
    }
    if (slots.size > 0) at.set(message.id, slots);
  });
  return { at, placed };
}

export interface ProjectedTranscript {
  list: ThreadMessageLike[];
  // A delegate task is still running.
  waitingOnAgents: boolean;
}

type Part = Exclude<ThreadMessageLike["content"], string>[number];

export function projectAgentTranscript(
  transcript: FlueConversationMessage[],
  options: ProjectTranscriptOptions
): ProjectedTranscript {
  const out: ThreadMessageLike[] = [];
  let waitingOnAgents = false;
  const newestAssistant = options.leadWorking
    ? [...transcript].reverse().find((m) => m.role === "assistant" && macOf(m) === null)
    : undefined;

  const userContent = (message: FlueConversationMessage): Part[] => {
    const content: Part[] = [];
    for (const part of message.parts) {
      if (part.type === "text" && part.text) content.push({ type: "text", text: part.text });
      else if (part.type === "file" && part.mediaType?.startsWith("image/") && part.url) {
        content.push({ type: "image", image: part.url });
      }
    }
    return content;
  };
  const shown = (message: FlueConversationMessage) =>
    message.display !== "hidden" && (!options.visibleOnly || message.display === "visible");
  const isUserMessage = (message: FlueConversationMessage) =>
    message.role === "user" && message.purpose === "user";
  const placement = placeJoinedMessages(transcript, options.deliveryPart, isUserMessage);

  for (const message of transcript) {
    if (!shown(message)) continue;

    const mac = macOf(message);
    if (mac !== null) {
      const before = out[out.length - 1]?.metadata?.custom as Partial<MacMessageData> | undefined;
      const custom: MacMessageData = { mac, opensRun: before?.mac !== mac, fixed: true, ...(message.metadata?.share === true ? { share: true } : {}) };
      const content = userContent(message);
      if (content.length === 0) continue;
      out.push(
        message.role === "user"
          ? { id: message.id, role: "user", content, metadata: { custom: { ...custom } } }
          : {
              id: message.id,
              role: "assistant",
              content: [{ type: "data-agent", data: options.dataFor(options.leadKey, { message }) }, ...content],
              metadata: { custom: { ...custom } },
            },
      );
      continue;
    }

    if (isUserMessage(message)) {
      if (placement.placed.has(message.id)) continue;
      const content = userContent(message);
      if (content.length > 0) out.push({ id: message.id, role: "user", content });
      continue;
    }
    if (message.role !== "assistant") continue;
    const joinedAt = placement.at.get(message.id);

    // Split the response into per-agent segments: the lead's own reasoning,
    // text, and tool calls stay under its badge, and every delegate task
    // becomes its own message under that agent's badge.
    let segment: Part[] = [];
    let segmentIndex = 0;
    const flushLead = () => {
      if (segment.length === 0) return;
      out.push({
        id: `${message.id}-lead-${segmentIndex++}`,
        role: "assistant",
        content: [
          {
            type: "data-agent",
            data: options.dataFor(options.leadKey, {
              ...(message === newestAssistant ? { working: true } : {}),
              message,
            }),
          },
          ...segment,
        ],
      });
      segment = [];
    };
    const showJoinedAfter = (partIndex: number) => {
      // Messages sent while this reply was running, shown where the agent
      // read them: the reply so far above, the rest below.
      for (const joined of joinedAt?.get(partIndex) ?? []) {
        // Work on an app is kept: its card is drawn there (app-cards.ts).
        const shows = segment.some((p) => p.type === "text" || (p.type === "tool-call" && appOfToolCall(p.toolName, p.result) !== null));
        if (options.workHidden && !shows) segment = [];
        else flushLead();
        const content = userContent(joined);
        if (content.length > 0) out.push({ id: joined.id, role: "user", content });
      }
    };
    let runShown = false;
    for (const [partIndex, part] of message.parts.entries()) {
      const isTask = part.type === "dynamic-tool" && part.toolName === "task";
      if (isTask && options.runs && !runShown) {
        // The reply's whole run, where its first task was launched.
        runShown = true;
        flushLead();
        const calls = message.parts.flatMap((p) => (p.type === "dynamic-tool" && p.toolCallId ? [p] : []));
        const run: RunPartData = {
          taskCallIds: calls.filter((p) => p.toolName === "task").map((p) => p.toolCallId),
          leadCallIds: calls.filter((p) => p.toolName !== "task").map((p) => p.toolCallId),
          running: message === newestAssistant,
        };
        out.push({ id: `${message.id}-run`, role: "assistant", content: [{ type: "data-run", data: run }] });
      }
      if (part.type === "reasoning" && part.text) {
        segment.push({ type: "reasoning", text: part.text });
      } else if (part.type === "text" && part.text) {
        segment.push({ type: "text", text: part.text });
      } else if (isTask && options.runs && options.workHidden) {
        // The run above stands for it.
        if (part.state === "input-available") waitingOnAgents = true;
      } else if (part.type === "dynamic-tool" && part.toolName === "task") {
        flushLead();
        const input = (part.input ?? {}) as Record<string, unknown>;
        const pending = part.state === "input-available";
        if (pending) waitingOnAgents = true;
        const agent = typeof input.agent === "string" ? input.agent : "delegate";
        out.push({
          id: `${message.id}-${part.toolCallId ?? segmentIndex++}`,
          role: "assistant",
          content: [
            { type: "data-agent", data: options.dataFor(agent, { working: pending, message }) },
            {
              type: "tool-call",
              toolCallId: part.toolCallId ?? `${message.id}-task-${segmentIndex}`,
              toolName: "task",
              args: input as unknown as Readonly<Record<string, string>>,
              result: pending
                ? undefined
                : part.state === "output-error"
                  ? (part.errorText ?? "failed")
                  : part.output,
              isError: part.state === "output-error",
            },
          ],
        });
      } else if (part.type === "dynamic-tool" && part.toolName === "build_apps") {
        // The builder's parallel app builds: one card per app, as if each
        // were its own delegate task (apps/agents/flue build_apps).
        flushLead();
        const pending = part.state === "input-available";
        if (pending) waitingOnAgents = true;
        const callId = part.toolCallId ?? `${message.id}-apps-${segmentIndex++}`;
        const reports = appReports(part.output);
        for (const { app, briefing } of appBriefings(part.input)) {
          const report = reports.get(app);
          out.push({
            id: `${message.id}-${callId}~${app}`,
            role: "assistant",
            content: [
              // "app-builder:gmail": the badge names the app.
              { type: "data-agent", data: options.dataFor(`${APP_BUILDER_KEY}:${app}`, { working: pending, message }) },
              {
                type: "tool-call",
                // The observer streams this app's activity under
                // "app-builder@<callId>~<app>", which the card looks up.
                toolCallId: `${callId}~${app}`,
                toolName: "task",
                args: { agent: APP_BUILDER_KEY, prompt: briefing, app },
                result: pending
                  ? undefined
                  : part.state === "output-error"
                    ? (part.errorText ?? "failed")
                    : (report?.report ?? "No report returned."),
                isError: part.state === "output-error" || report?.ok === false,
              },
            ],
          });
        }
      } else if (part.type === "dynamic-tool" && options.includeToolCalls) {
        const pending = part.state === "input-available";
        segment.push({
          type: "tool-call",
          toolCallId: part.toolCallId ?? `${message.id}-${part.toolName}-${segmentIndex}`,
          toolName: part.toolName,
          args: (part.input ?? {}) as unknown as Readonly<Record<string, string>>,
          result: pending
            ? undefined
            : part.state === "output-error"
              ? (part.errorText ?? "failed")
              : (part.output ?? ""),
          isError: part.state === "output-error",
        });
      }
      // Other tool calls (heartbeats, block publishing, ...) are plumbing
      // and stay out of the chat unless the surface asked for them.
      showJoinedAfter(partIndex);
    }
    flushLead();
  }
  return { list: out, waitingOnAgents };
}
