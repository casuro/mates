"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { makeAssistantDataUI, makeAssistantToolUI } from "@assistant-ui/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { PICTURES_AS_LINKS } from "@/components/ai/picture-link";
import { Robot } from "@phosphor-icons/react/ssr";
import { getCatalogModel } from "../../../convex/lib/ai/catalog";
import {
  MateMascot,
  type MascotTeam,
} from "@/components/ui/mate-mascot";
import type { OwnAvatar } from "@/lib/own-avatar";
import type { AgentBadgeData } from "@/lib/mate-chat/project-transcript";

// The projection of a Flue conversation into these messages is pure and
// lives in lib/mate-chat, where the iPhone app reads it too.
export {
  projectAgentTranscript,
  type AgentBadgeData,
  type ProjectTranscriptOptions,
  type ProjectedTranscript,
  type RunPartData,
} from "@/lib/mate-chat/project-transcript";

// One thread design for every agent conversation Casuro renders: a mate,
// and the app builder (builder + its sub-agents). A Flue conversation is projected into assistant-ui
// messages where every agent's work sits under its own badge, and delegate
// fan-outs (the runtime's `task` tool) render as that agent's card.

export type PhosphorIcon = typeof Robot;

export interface AgentMeta {
  icon: PhosphorIcon;
  bg: string;
  fg: string;
  name: string;
  role: string;
  /** Its colour, hex (agent-visuals COLOR_CHOICES). */
  ink?: string;
  /** Whose agent it is, when it is no mate. */
  team?: MascotTeam;
  /** What it is drawn as (convex/lib/agentLooks shapeOf). */
  shape?: string;
  /** The own avatar of a mate that has one; it goes before the shape. */
  avatar?: OwnAvatar | null;
  /**
   * No header, for a chat that hides the working: the thread's Working
   * slot shows the busy agent, and the answer stands on its own.
   */
  compact?: boolean;
  /**
   * One line of face, name and time, for a thread several people write in
   * (the app builder), where every message is headed the same way.
   */
  line?: boolean;
}

// Resolves an agent key (plus any creator-chosen icon/color hints) to how it
// is presented. Each surface supplies its own roster.
export type AgentMetaResolver = (
  key: string,
  hint?: { icon?: string | null; color?: string | null }
) => AgentMeta;

export const AgentMetaContext = createContext<AgentMetaResolver>(() => ({
  icon: Robot,
  bg: "bg-casuro-muted",
  fg: "text-casuro-dark/70",
  name: "Agent",
  role: "Specialist agent",
}));

// Live per-agent activity (thinking/tool/status) for delegates still at
// work, when the surface has a side channel for it. Empty by default.
export interface AgentActivity {
  agent: string;
  kind: "thinking" | "tool" | "status";
  text: string;
  at: number;
}
export const ActivityContext = createContext<AgentActivity[]>([]);

// True once the surface's session has ended (completed or failed), so a
// delegate task that never reported reads as unfinished, not as running.
export const ThreadSettledContext = createContext(false);

/**
 * What the badge calls the model: the catalog's name for it, and the id's
 * own tail for a model the catalog does not carry, unless the thread's
 * owner passes the name its organization knows it by (modelName). A router
 * is the answer itself, not the model it happened to pick this turn: a
 * thread whose name changed line to line would read as several assistants
 * rather than one.
 */
function modelBadgeName(model: string): string {
  if (model.startsWith("casuro/")) return "Mates";
  return getCatalogModel(model)?.label ?? model.split("/").pop() ?? model;
}

// Agent header rendered from the "data-agent" part that leads every message
// segment: provider-logo avatar + role chip + name, with reasoning, tools,
// and output below (the Thread element indents them under it).
export const AgentBadge = makeAssistantDataUI<AgentBadgeData>({
  name: "agent",
  render: function Badge({ data }) {
    const resolve = useContext(AgentMetaContext);
    const meta = resolve(data.agent, { icon: data.icon, color: data.color });
    // Frozen at rest: a thread holds many badges, and a live one plays video.
    const working = Boolean(data.working);
    const modelName = data.model ? (data.modelName ?? modelBadgeName(data.model)) : null;
    // The quiet header is no header: the thread shows the working agent
    // beneath its text (ThreadComponents.Working), and the answer needs no
    // label.
    if (meta.compact) return null;
    if (meta.line) {
      // The line is one text line tall and the face is taller: it starts
      // level with the name and runs down beside the first line of what
      // follows, which sits directly under the name. No maker's mark on
      // the face: the line is about who is speaking.
      return (
        <div className="-ml-[42px] flex h-[21px] items-center gap-[10px]">
          <span className="flex size-[32px] shrink-0 items-center justify-center self-start">
            <MateMascot
              size={32}
              working={working}
              frozen={!working}
              ink={meta.ink}
              shape={meta.shape}
              avatar={meta.avatar}
              team={meta.team}
              label={meta.name}
            />
          </span>
          <span className="truncate text-[14px] font-semibold text-casuro-dark">{meta.name}</span>
          {data.time && <span className="shrink-0 text-xs text-casuro-dark/45">{data.time}</span>}
        </div>
      );
    }
    return (
      <div className="-ml-10 mt-4 mb-1 flex items-center gap-2.5">
        <MateMascot
          size={32}
          working={working}
          frozen={!working}
          model={data.model}
          ink={meta.ink}
          shape={meta.shape}
          avatar={meta.avatar}
          team={meta.team}
          label={meta.name}
        />
        <span className="flex flex-col leading-tight">
          <span className="text-sm font-semibold text-casuro-dark">
            {meta.name}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {meta.role}
            {modelName ? ` · ${modelName}` : ""}
          </span>
        </span>
      </div>
    );
  },
});

// Compact markdown rendering for delegate reports, clamped behind
// "Show more" so long analyses don't flood the thread.
const MD_STYLES =
  "text-sm text-casuro-dark [&_p]:mb-2 [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 " +
  "[&_ol]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:mb-0.5 " +
  "[&_h1]:text-sm [&_h1]:font-semibold [&_h1]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:mb-1 " +
  "[&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mb-1 [&_strong]:font-semibold " +
  "[&_code]:text-xs [&_code]:bg-black/5 [&_code]:px-1 [&_code]:rounded " +
  "[&_table]:text-xs [&_table]:my-2 [&_th]:text-left [&_th]:pr-4 [&_th]:pb-1 [&_td]:pr-4 [&_td]:align-top " +
  "[&_blockquote]:border-l-2 [&_blockquote]:pl-2 [&_blockquote]:text-muted-foreground [&_hr]:my-2";

export function DelegateReport({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 480;
  return (
    <div>
      <div className={long && !expanded ? "relative max-h-36 overflow-hidden" : undefined}>
        <div className={MD_STYLES}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={PICTURES_AS_LINKS}>{text}</ReactMarkdown>
        </div>
        {long && !expanded && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-casuro-muted to-transparent" />
        )}
      </div>
      {long && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

// Delegate work renders directly under its agent badge — never folded
// into the default "N tool calls" collapsible.
export const PassthroughToolGroup = ({ children }: { children?: React.ReactNode }) => (
  <>{children}</>
);

// Delegate fan-outs ("task" tool calls): the body under the agent's badge —
// its report once done, plus the briefing it was given.
export const TaskToolUI = makeAssistantToolUI<{ agent?: string; prompt?: string }, unknown>({
  toolName: "task",
  render: function TaskCard({ args, result, isError, toolCallId }) {
    // assistant-ui's status reflects the thread's generation state, which an
    // external store doesn't drive — a delegate is "working" simply while
    // its tool call has no recorded result yet.
    const running = result === undefined && !isError;
    const activity = useContext(ActivityContext);
    const settled = useContext(ThreadSettledContext);
    // Parallel same-kind delegates each stream under agent@toolCallId.
    const live = running
      ? (activity.find((a) => a.agent === `${args.agent}@${toolCallId}`) ??
        activity.find((a) => a.agent === args.agent))
      : undefined;
    const resultText =
      typeof result === "string" ? result : result ? JSON.stringify(result, null, 2) : "";
    return (
      <div className="rounded-xl border border-casuro-dark/8 bg-casuro-muted/60 p-3">
        {args.prompt && (
          <details className="mb-1">
            <summary className="text-[11px] text-muted-foreground cursor-pointer select-none">
              Briefing
            </summary>
            <p className="mt-1 text-xs text-muted-foreground whitespace-pre-wrap">
              {args.prompt}
            </p>
          </details>
        )}
        {resultText ? (
          <DelegateReport
            text={resultText.length > 12000 ? resultText.slice(0, 12000) + " …" : resultText}
          />
        ) : running && settled ? (
          <p className="text-sm text-muted-foreground italic">
            Did not finish before the evaluation ended.
          </p>
        ) : running ? (
          <div className="text-sm text-muted-foreground">
            {live ? (
              <p className="italic whitespace-pre-wrap">
                {live.kind === "thinking" ? "🧠 " : live.kind === "tool" ? "🔧 " : ""}
                {live.kind === "thinking" ? `…${live.text}` : live.text}
              </p>
            ) : (
              <p className="italic">Working on it…</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground italic">No report returned.</p>
        )}
      </div>
    );
  },
});

// ---------------------------------------------------------------------------
// Render pacing

// A streaming turn delivers a token every few milliseconds, and every one
// re-projects the transcript and re-renders the growing reasoning block as
// markdown - quadratic work that pegged a renderer at 100% CPU on a long
// think. Pace the value the thread renders from to a few updates per second;
// the trailing update always lands, so nothing is lost when the stream goes
// quiet.
export function useThrottledValue<T>(value: T, intervalMs = 250): T {
  const [throttled, setThrottled] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    const due = lastAt.current + intervalMs - Date.now();
    if (due <= 0) {
      lastAt.current = Date.now();
      setThrottled(value);
      return;
    }
    const timer = setTimeout(() => {
      lastAt.current = Date.now();
      setThrottled(value);
    }, due);
    return () => clearTimeout(timer);
  }, [value, intervalMs]);
  return throttled;
}
