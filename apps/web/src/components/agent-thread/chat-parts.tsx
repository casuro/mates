"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from "react";
import { useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import type { OrbState } from "thinking-orbs";
import type { ThreadGroupPart } from "@/components/assistant-ui/elements/thread.aui";
import type { PhosphorIcon } from "@/components/agent-thread/agent-thread";
import { ShimmerText } from "@/components/ui/shimmer-text";
import AILoadingStep, { formatStepTime } from "@/components/kokonutui/ai-loading";
import AIToolCalls, { type ToolCallItem, type ToolCallState } from "@/components/kokonutui/ai-tool-calls";
import { cn } from "@/lib/utils";
import { CaretRight, Wrench } from "@phosphor-icons/react/ssr";

// The parts a chat with an agent is drawn from, the app builder's and a
// mate's alike: a tool call as a compact row, consecutive calls folded into
// one line, the agent's thinking as one step, the orb that says what it is
// doing, and the line above a person's message.

/** Pretty-print a payload for the expanded view, capped so a giant bundle
 * write can't flood the panel. */
function previewPayload(value: unknown, max = 1200): string {
  if (value == null || value === "") return "";
  const text =
    typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
  return text.length > max ? text.slice(0, max).trimEnd() + "\n…" : text;
}

export type ToolRowSpec = { icon: PhosphorIcon; running: string; done: string };

/** One tool call as a compact, expandable row. Each thread passes its own
 * `row` copy and `detail`. */
export function ToolRow({
  toolName,
  args,
  result,
  isError,
  row: rowSpec,
  detail: detailText,
}: {
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  row?: ToolRowSpec;
  detail?: string;
}) {
  const [open, setOpen] = useState(false);
  const row = rowSpec ?? {
    icon: Wrench,
    running: "Working",
    done: "Done",
  };
  const Icon = row.icon;
  const running = result === undefined && !isError;
  // A row is drawn again on every update of a running turn, and a thread
  // holds hundreds: the payloads (a whole file for a write) are only put
  // into words once the row is opened.
  const expandable =
    Object.keys(args).length > 0 || (result !== undefined && result !== null && result !== "");
  const input = open ? previewPayload(args) : "";
  const output = open ? previewPayload(result) : "";
  const detail = detailText ?? "";

  return (
    <div className="text-xs">
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground",
          expandable
            ? "cursor-pointer transition-colors hover:bg-muted/60 hover:text-foreground"
            : "cursor-default",
        )}
      >
        <Icon
          className={cn(
            "size-3.5 shrink-0",
            isError ? "text-destructive" : "text-muted-foreground/70",
          )}
        />
        {running ? (
          <ShimmerText className="shrink-0">{row.running}</ShimmerText>
        ) : (
          <span className={cn("shrink-0", isError && "text-destructive")}>
            {isError ? `${row.done} — failed` : row.done}
          </span>
        )}
        {detail && (
          <span className="min-w-0 truncate text-muted-foreground/60">
            {detail}
          </span>
        )}
        {expandable && (
          <CaretRight
            className={cn(
              "ml-auto size-3 shrink-0 text-muted-foreground/40 transition-transform",
              open && "rotate-90",
            )}
          />
        )}
      </button>
      {expandable && open && (
        <div className="mb-1.5 ml-6 mt-1 max-h-52 space-y-2 overflow-y-auto rounded-md border border-border/60 bg-muted/40 p-2.5 text-[11px] leading-relaxed">
          {input && (
            <div>
              <p className="mb-0.5 font-medium text-muted-foreground">
                {toolName}
              </p>
              <pre className="whitespace-pre-wrap break-all font-mono text-muted-foreground/80">
                {input}
              </pre>
            </div>
          )}
          {output && (
            <div>
              <p
                className={cn(
                  "mb-0.5 font-medium",
                  isError ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {isError ? "Error" : "Result"}
              </p>
              <pre
                className={cn(
                  "whitespace-pre-wrap break-all font-mono",
                  isError ? "text-destructive/80" : "text-muted-foreground/80",
                )}
              >
                {output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Pick the orb animation that matches what the agent is doing. */
export function orbState(status: string): OrbState {
  if (status.startsWith("Thinking")) return "solving";
  if (status.startsWith("Replying")) return "composing";
  if (status.startsWith("Writing") || status.startsWith("Drafting"))
    return "weaving";
  if (
    status.startsWith("Searching") ||
    status.startsWith("Reading") ||
    status.startsWith("Loading")
  ) {
    return "searching";
  }
  if (status.startsWith("Publishing") || status.startsWith("Delegating"))
    return "connecting";
  if (status.startsWith("Composing") || status.startsWith("Using"))
    return "weaving";
  if (status.startsWith("Waiting")) return "breathing";
  return "working";
}

/**
 * A chat's type, the builder's and a mate's alike: 14px on a 21px line for
 * everything that is read or typed (messages, lists, the message box), so
 * the thread and the box under it are one size. Set in px: the app's root
 * size is raised for Funnel Sans, so a rem size would not land on 14. The
 * Thread element's own parts ask for a looser line, hence the overrides.
 */
export const CHAT_TYPE =
  "text-[14px] leading-[21px] [&_.aui-md-p]:leading-[21px] [&_.aui-md-li]:leading-[21px] [&_[data-slot$=assistant-message-content]]:leading-[21px] [&_.aui-user-message-content]:leading-[21px]";

// A tool the thread has no row of its own for (a plugin's, a skill's): the
// same compact row as the rest, named by the tool.
export const CompactToolFallback: ToolCallMessagePartComponent = ({ toolName, args, result, isError }) => (
  <ToolRow
    toolName={toolName}
    args={(args ?? {}) as Record<string, unknown>}
    result={result}
    isError={Boolean(isError)}
    row={{ icon: Wrench, running: `Using ${toolName}`, done: `Used ${toolName}` }}
    detail=""
  />
);

// A build turn is dozens of file edits in a row. The Thread element hands
// consecutive tool calls over as one group, drawn as Kokonut UI's AI Tool
// Calls: one line that is open while the calls run and folds to their icons
// and a count once they end, with each call's row under it. A single call
// is its row alone. `rows` names the thread's tools, for the icons.
export function makeToolGroup(rows: Record<string, ToolRowSpec>) {
  return function ToolGroup({ group, children }: PropsWithChildren<{ group: ThreadGroupPart }>) {
    // The group's calls as one string, so the selector's result is stable:
    // "<call id>,<tool name>,<state>" per call.
    const signature = useAuiState((s) =>
      group.indices
        .map((index) => {
          const part = s.message.parts[index];
          if (part?.type !== "tool-call") return "";
          const state: ToolCallState =
            part.status.type === "running" || part.status.type === "requires-action"
              ? "input-available"
              : part.isError || part.status.type === "incomplete"
                ? "output-error"
                : "output-available";
          return `${part.toolCallId},${part.toolName},${state}`;
        })
        .filter(Boolean)
        .join(";"),
    );
    const calls = useMemo<ToolCallItem[]>(
      () =>
        signature.split(";").filter(Boolean).map((entry) => {
          const [id, tool, state] = entry.split(",");
          const Icon = rows[tool]?.icon ?? Wrench;
          return { id, tool, state: state as ToolCallState, icon: <Icon /> };
        }),
      [signature],
    );
    if (calls.length <= 1) return <>{children}</>;
    return (
      <AIToolCalls calls={calls} className="my-0.5">
        {children}
      </AIToolCalls>
    );
  };
}

/** How long a group has been running, as this component saw it; null for one that was over when it mounted. */
function useRunTime(running: boolean) {
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    if (!running) return;
    const start = performance.now();
    const tick = setInterval(() => setMs(performance.now() - start), 100);
    return () => clearInterval(tick);
  }, [running]);
  return ms;
}

// What the agent thought before it spoke or acted, drawn as Kokonut UI's AI
// Loading step: "Thinking" with its latest lines while it thinks, then a
// tick and how long it took, opening onto the whole of it.
export function ThinkingGroup({ group, children }: PropsWithChildren<{ group: ThreadGroupPart }>) {
  const running = group.status.type === "running";
  const text = useAuiState((s) =>
    group.indices
      .map((index) => {
        const part = s.message.parts[index];
        return part?.type === "reasoning" ? part.text : "";
      })
      .join("\n"),
  );
  const lines = useMemo(() => text.split("\n").map((line) => line.trim()).filter(Boolean), [text]);
  const time = useRunTime(running);
  const label = running ? "Thinking" : time === null ? "Thought it through" : `Thought for ${formatStepTime(time)}`;
  return (
    <AILoadingStep label={label} status={running ? "running" : "done"} lines={lines} className="my-0.5">
      {children}
    </AILoadingStep>
  );
}

/** A person in the chat, and when their message was sent. */
export type ChatPerson = { name: string; imageUrl?: string; time?: string };

/** Each of the people's messages, by its id, to who sent it and when. */
export const ChatPeopleContext = createContext<Map<string, ChatPerson>>(new Map());

/**
 * A message's time as a chat words it: the hour and minute for one sent
 * today, with the weekday for one from the last week, and the date beyond.
 */
export function messageTime(iso: string | undefined, today: string): string | undefined {
  if (!iso) return undefined;
  const sent = new Date(iso);
  if (Number.isNaN(sent.getTime())) return undefined;
  const time = sent.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (sent.toDateString() === today) return time;
  const daysAgo = (new Date(today).getTime() - sent.getTime()) / 86_400_000;
  const day =
    daysAgo < 6
      ? sent.toLocaleDateString([], { weekday: "short" })
      : sent.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day} ${time}`;
}

// The line above a person's message: their picture, their name and the
// time, as an agent's reply is headed (agent-thread's AgentBadge, `line`).
export function ChatPersonHeader() {
  const messageId = useAuiState((s) => s.message.id);
  const person = useContext(ChatPeopleContext).get(messageId);
  const name = person?.name ?? "Someone";
  return (
    // One text line tall, with the picture taller than it: the picture
    // starts level with the name and runs down beside the first line of
    // the message, which sits directly under the name.
    <div className="flex h-[21px] items-center gap-[10px]">
      <span className="flex size-[32px] shrink-0 items-center justify-center self-start">
        {person?.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a small avatar from the identity provider
          <img src={person.imageUrl} alt="" className="size-[32px] rounded-lg object-cover" />
        ) : (
          <span className="flex size-[32px] items-center justify-center rounded-lg bg-casuro-muted text-[13px] font-medium text-casuro-dark">
            {name.charAt(0).toUpperCase()}
          </span>
        )}
      </span>
      <span className="truncate text-[14px] font-semibold text-casuro-dark">{name}</span>
      {person?.time && <span className="shrink-0 text-xs text-casuro-dark/45">{person.time}</span>}
    </div>
  );
}
