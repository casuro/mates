"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AssistantRuntimeProvider,
  makeAssistantToolUI,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { createFlueClient, FlueApiError, type FlueConversationMessage } from "@flue/sdk";
import { useUser } from "@clerk/nextjs";
import { useAction, useMutation, useQuery } from "convex/react";
import {
  ArrowsClockwise,
  ChatCircleDots,
  CloudArrowUp,
  Eye,
  FileText,
  Hammer,
  ImageSquare,
  Key,
  MagnifyingGlass,
  PencilSimple,
  Stop,
  Table,
  Terminal,
  UserPlus,
  Warning,
} from "@phosphor-icons/react/ssr";
import { ThinkingOrb } from "thinking-orbs";
import { toast } from "sonner";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import {
  AgentBadge,
  AgentMetaContext,
  TaskToolUI,
  projectAgentTranscript,
  useThrottledValue,
  type AgentMetaResolver,
} from "@/components/agent-thread/agent-thread";
import {
  EarlierMessages,
  EarlierMessagesContext,
  type EarlierMessagesState,
} from "@/components/agent-thread/earlier-messages";
import { ProviderLogo, opticalSize, providerName } from "@/components/ai/provider-logo";
import AIModelSelector, { type EffortLevel, type ModelSelection } from "@/components/kokonutui/ai-model-selector";
import { CallLines, VoiceButton } from "@/components/mates/voice-button";
import { useVoiceCall } from "@/hooks/use-voice-call";
import { appVoice, type Voice } from "@/lib/mate-chat/voice-call";
import { chatDigest, latestReply } from "@/lib/mate-chat/voice-chat";
import AIComposer, { ComposerNote } from "@/components/kokonutui/ai-composer";
import { MateRunUI, RunStepsContext, type RunWords } from "@/components/mates/mate-run";
import { helperLook } from "../../../convex/lib/agentLooks";
import { avatarOf } from "@/lib/own-avatar";
import { answersOnly } from "@/lib/mate-chat/transcript";
import { THINKING_OPTIONS, customAgentVisual, type ThinkingOption } from "@/components/panel/agent-visuals";
import {
  CHAT_TYPE,
  ChatPeopleContext,
  ChatPersonHeader,
  CompactToolFallback,
  ThinkingGroup,
  ToolRow,
  makeToolGroup,
  messageTime,
  orbState,
  type ChatPerson,
  type ToolRowSpec,
} from "@/components/agent-thread/chat-parts";
import { formatElapsed, glimpse, settlementReason } from "@/lib/mate-chat/tool-facts";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { useFlueConversation } from "@/hooks/use-flue-conversation";
import { readAskImage, type AskImage } from "@/lib/mate-pending-ask";
import { runsUnderHeaders } from "@/lib/run-headers";
import type { RunStep } from "@/lib/run-lanes";
import { cn } from "@/lib/utils";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CASURO_AUTO } from "../../../convex/lib/ai/routing";
import { BuilderQuestions } from "./builder-questions";
import { GitHubChatCard, withGitHubCards } from "./github-chat-card";
import { openAsk } from "./builder-questions-logic";
import { errorMessage } from "./logic";
import { useApp, asAppId, useBuilderFace, type BuilderFace } from "./use-app";

// The chat with the app builder (the Flue agent micro-app-builder),
// reached through /api/flue/apps/<sessionId>, which checks the person may
// manage the app and holds Flue's credentials. Drawn from the shared chat
// parts (components/agent-thread/chat-parts.tsx): the Thread with every
// message under a face, a name and the time, the builder's tool calls
// folded into one line, and the Kokonut prompt box on its soft frame, with
// what the builder is doing on top of it, attachments, and the builder's
// model and thinking level.

export function appConversationUrl(sessionId: string): string {
  return `/api/flue/apps/${sessionId}`;
}

/** A one-off message from the page itself (the Approve button's cue). */
export async function sendAppBuilderMessage(sessionId: string, body: string) {
  const client = createFlueClient({ url: appConversationUrl(sessionId) });
  await client.send({ message: { kind: "user", body } });
}

// The app builder's tools, each as a row: what it is doing, then what it did.
const TOOL_ROWS: Record<string, ToolRowSpec> = {
  write: { icon: PencilSimple, running: "Writing the app", done: "Updated the app" },
  edit: { icon: PencilSimple, running: "Writing the app", done: "Updated the app" },
  read: { icon: FileText, running: "Reading the app", done: "Read the app" },
  bash: { icon: Terminal, running: "Running a command", done: "Ran a command" },
  grep: { icon: MagnifyingGlass, running: "Searching files", done: "Searched files" },
  glob: { icon: MagnifyingGlass, running: "Searching files", done: "Searched files" },
  save_data_model: { icon: Table, running: "Writing the data model", done: "Data model saved" },
  check: { icon: MagnifyingGlass, running: "Checking the app", done: "Checked the app" },
  commit: { icon: CloudArrowUp, running: "Saving a version", done: "Saved a version" },
  declare_secret: { icon: Key, running: "Declaring a secret", done: "Declared a secret" },
  restart_preview: { icon: ArrowsClockwise, running: "Restarting the preview", done: "Preview restarted" },
  web_search: { icon: MagnifyingGlass, running: "Searching the web", done: "Searched the web" },
  web_fetch: { icon: FileText, running: "Reading a page", done: "Read a page" },
  generate_image: { icon: ImageSquare, running: "Making a picture", done: "Made a picture" },
  list_models: { icon: MagnifyingGlass, running: "Looking at the models", done: "Looked at the models" },
  create_agent: { icon: UserPlus, running: "Creating a sub-agent", done: "Created a sub-agent" },
  remove_agent: { icon: UserPlus, running: "Removing a sub-agent", done: "Removed a sub-agent" },
  name_app: { icon: PencilSimple, running: "Naming the app", done: "Named the app" },
  look: { icon: Eye, running: "Looking at the app", done: "Looked at the app" },
  ask_owner: { icon: ChatCircleDots, running: "Asking you", done: "Asked you" },
};

/** A short, safe detail for a tool call: a file or a name, never the payload. */
function toolDetail(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case "write":
    case "edit":
    case "read":
      return typeof args.path === "string" ? (args.path.split("/").pop() ?? "") : "";
    case "bash":
      return typeof args.command === "string" ? glimpse(args.command, 44) : "";
    case "name_app":
    case "declare_secret":
    case "create_agent":
    case "remove_agent":
      return typeof args.name === "string" ? args.name : "";
    case "look":
      return typeof args.path === "string" ? args.path : "/";
    case "web_search":
      return typeof args.query === "string" ? glimpse(args.query, 44) : "";
    case "generate_image":
      return typeof args.prompt === "string" ? glimpse(args.prompt, 44) : "";
    default:
      return "";
  }
}

const APP_TOOL_UIS = Object.keys(TOOL_ROWS).map((toolName) =>
  makeAssistantToolUI<Record<string, unknown>, unknown>({
    toolName,
    render: ({ args, result, isError }) => (
      <ToolRow
        toolName={toolName}
        args={args ?? {}}
        result={result}
        isError={Boolean(isError)}
        row={TOOL_ROWS[toolName]}
        detail={toolDetail(toolName, args ?? {})}
      />
    ),
  }),
);

const AppToolGroup = makeToolGroup(TOOL_ROWS);

// The app builder's character: the penguin, in the chat and in the panel's
// title alike (a MASCOT_CHARACTERS id, convex/lib/agentLooks.ts).
export const APP_BUILDER_CHARACTER = "penguin";

const BUILDER_META = {
  icon: Hammer,
  bg: "bg-violet-100 dark:bg-violet-900/40",
  fg: "text-violet-600 dark:text-violet-400",
  team: "builder" as const,
  name: "Builder",
  role: "Designs and builds the app",
  shape: APP_BUILDER_CHARACTER,
  line: true,
};
// A sub-agent's name as a person reads it: "seed_writer" is "Seed writer".
const agentTitle = (key: string) => {
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Sub-agent";
};
// Who speaks under each badge: the builder, its research helper, or a
// sub-agent it created for itself, each under its own name, so work handed
// to one does not read as the builder gone quiet.
const metaResolver = (mate: BuilderFace | null): AgentMetaResolver => {
  // The helpers in the order they came, so that several at once look different.
  const helpers = new Map<string, number>();
  return (key, hint) => {
    if (key === "builder") {
      // Working as a mate, the builder is drawn as that mate.
      return mate
        ? { ...BUILDER_META, name: mate.name, shape: mate.shape || undefined, avatar: avatarOf(mate), team: undefined }
        : BUILDER_META;
    }
    if (!helpers.has(key)) helpers.set(key, helpers.size);
    const look = helperLook(helpers.get(key) ?? 0, mate?.shape || APP_BUILDER_CHARACTER);
    return {
      ...customAgentVisual(hint?.icon, hint?.color ?? look.color ?? (key === "helper" ? "sky" : "violet")),
      shape: look.shape,
      team: "builder" as const,
      line: true,
      name: agentTitle(key),
      role: key === "helper" ? "Researches the web for the builder" : "A sub-agent the builder created",
    };
  };
};

// The message that carries the pictures of the builder's look at its own
// preview opens with this (apps/agents/flue micro-app-builder.ts,
// DESIGN_REVIEW_MARKER).
const DESIGN_REVIEW_MARKER = "[Design review]";

export function isDesignReview(message: FlueConversationMessage): boolean {
  if (message.role !== "user") return false;
  const first = message.parts.find((part) => part.type === "text");
  return first?.type === "text" && first.text.trimStart().startsWith(DESIGN_REVIEW_MARKER);
}

function liveStatus(messages: FlueConversationMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role !== "system");
  if (!last || last.role === "user") return "Waiting for the builder…";
  for (let i = last.parts.length - 1; i >= 0; i--) {
    const part = last.parts[i];
    if (part.type === "dynamic-tool" && part.state === "input-available") {
      if (part.toolName === "task") {
        const agent = (part.input as { agent?: unknown } | undefined)?.agent;
        return typeof agent === "string" ? `${agentTitle(agent)} is working…` : "Delegating…";
      }
      return `${TOOL_ROWS[part.toolName]?.running ?? "Working"}…`;
    }
    if (part.type === "reasoning" && part.state === "streaming") return "Thinking…";
    if (part.type === "text" && part.state === "streaming") return "Replying…";
  }
  return "Working…";
}

// The lanes' words for the builder's team (a mate's are its research and helpers).
const TEAM_WORDS: RunWords = { title: "Team", one: "agent", many: "agents", replay: "How the builder and its agents did this" };

const AppBuilderWelcome = () => (
  <div className="flex flex-1 items-start px-1 py-2 text-[14px] leading-[21px] text-muted-foreground">
    Say what the app is for and who uses it. The builder starts building right away.
  </div>
);

export function AppBuilderChat({
  appId,
  sessionId,
  disabled,
  showReasoning = false,
  onWorkingChange,
}: {
  appId: string;
  sessionId: string;
  /** The app was deleted: the builder takes no messages. */
  disabled?: boolean;
  /** Told when the builder starts and stops working on a message, for the page's own sign of it. */
  onWorkingChange?: (working: boolean) => void;
  /** The builder's thinking and tool calls, off unless switched on. */
  showReasoning?: boolean;
}) {
  const url = appConversationUrl(sessionId);
  const agent = useFlueConversation({ url, live: "long-poll" });

  // Busy while the newest submission is unsettled: a build turn spends
  // minutes in the sandbox with no text, and a reload must not show it idle.
  const lastMessage = agent.messages[agent.messages.length - 1];
  const unsettled =
    lastMessage?.submissionId !== undefined &&
    !agent.settlements.some((s) => s.submissionId === lastMessage.submissionId);
  const isBusy = agent.status === "submitted" || agent.status === "streaming" || unsettled;
  // Working: Flue has taken the message and the turn is running. Not while
  // the message is still on its way (submitted): the sign of work starts
  // once, when the work does, rather than on the send and again when Flue
  // takes the message under its own id.
  const working = agent.status === "streaming" || unsettled;
  useEffect(() => {
    onWorkingChange?.(working);
  }, [working, onWorkingChange]);
  useEffect(() => () => onWorkingChange?.(false), [onWorkingChange]);
  const lastSettlement = agent.settlements[agent.settlements.length - 1];
  const failure =
    !isBusy && lastSettlement && lastSettlement.outcome !== "completed"
      ? { outcome: lastSettlement.outcome, reason: settlementReason(lastSettlement.error) }
      : null;

  const face = useBuilderFace(appId);
  const resolveMeta = useMemo(() => metaResolver(face), [face]);
  const everyMessage = useThrottledValue(agent.messages, 300);
  // The builder's looks at its own preview are its working material, not
  // part of the conversation with the owner.
  const messages = useMemo(() => everyMessage.filter((m) => !isDesignReview(m)), [everyMessage]);

  // The Approve button sends from outside this hook, and a new app starts
  // with no conversation: while absent, look again every few seconds.
  const absent = agent.historyReady && agent.messages.length === 0;
  const { refresh, sendMessage, loadOlder } = agent;
  useEffect(() => {
    if (!absent) return;
    const interval = setInterval(refresh, 3000);
    return () => clearInterval(interval);
  }, [absent, refresh]);

  // An app created from a description starts with it: once the chat knows
  // the conversation is empty, the description is taken from the app, which
  // clears it in the same step, and sent as the first message.
  const takePendingPrompt = useMutation(api.microApps.apps.takePendingPrompt);
  const opened = useRef(false);
  useEffect(() => {
    if (!absent || disabled || opened.current) return;
    opened.current = true;
    void takePendingPrompt({ appId: asAppId(appId) })
      .then((prompt) => (prompt ? sendMessage(prompt) : undefined))
      .catch(() => toast.error("Could not send your description to the builder"));
  }, [absent, disabled, appId, sendMessage, takePendingPrompt]);

  // Who sent each of the people's messages, and when. Flue keeps what was
  // said; the app's proxy records who said it (microApps.apps.recordSender).
  // A message from before that record
  // existed goes under the person who started the app's builder, and one
  // still on its way under the person looking at it.
  const senders = useQuery(api.microApps.apps.messageSenders, { sessionId: sessionId as Id<"microAppSessions"> });
  const { user: me } = useUser();
  const [today] = useState(() => new Date().toDateString());
  const people = useMemo(() => {
    const byMessage = new Map<string, ChatPerson>();
    const mine: ChatPerson = { name: me?.fullName || me?.firstName || "You", imageUrl: me?.imageUrl };
    for (const message of messages) {
      if (message.role !== "user") continue;
      const recorded = message.submissionId ? senders?.bySubmission?.[message.submissionId] : undefined;
      const sender = recorded ?? (message.timestamp ? (senders?.creator ?? mine) : mine);
      byMessage.set(message.id, { ...sender, time: messageTime(message.timestamp, today) });
    }
    return byMessage;
  }, [messages, senders, me?.fullName, me?.firstName, me?.imageUrl, today]);

  const shown = useMemo(() => (showReasoning ? messages : answersOnly(messages)), [messages, showReasoning]);
  const projected = useMemo(
    () =>
      projectAgentTranscript(shown, {
        leadKey: "builder",
        includeToolCalls: true,
        visibleOnly: true,
        workHidden: !showReasoning,
        leadWorking: working,
        // A message sent while the builder worked is drawn where it read it.
        deliveryPart: "delivery",
        // A reply's sub-agents are drawn together, as lanes
        // (components/mates/mate-run.tsx): one light strip for the builder
        // and everyone it launched, in place of a card each.
        runs: true,
        dataFor: (key, { working, message }) => {
          // The model that answered, stamped by the agent on each reply;
          // a sub-agent runs on its own.
          const ran = key === "builder" ? message.metadata?.builderModel : undefined;
          return {
            agent: key,
            ...(working !== undefined ? { working } : {}),
            ...(typeof ran === "string" ? { model: ran } : {}),
            time: messageTime(message.timestamp, today),
          };
        },
      }),
    [shown, working, showReasoning, today],
  );

  // What the builder and its sub-agents did, step by step, for the lanes
  // of a reply that launched any. Flue records it; it is read once when the
  // chat holds such a reply, and every couple of seconds while the builder
  // works (as a mate's chat does).
  const [runSteps, setRunSteps] = useState<RunStep[]>([]);
  const hasAgents = useMemo(
    () => messages.some((m) => m.role === "assistant" && m.parts.some((part) => part.type === "dynamic-tool" && part.toolName === "task")),
    [messages],
  );
  useEffect(() => {
    if (!hasAgents) return;
    let live = true;
    const load = () => {
      fetch(`${url}/steps`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { steps?: RunStep[] } | null) => {
          if (live && body?.steps) setRunSteps(body.steps);
        })
        .catch(() => {});
    };
    load();
    if (!isBusy) return () => { live = false; };
    const interval = setInterval(load, 2500);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [hasAgents, isBusy, url]);
  const runContext = useMemo(() => ({ steps: runSteps, leadName: "Builder", words: TEAM_WORDS, dense: true }), [runSteps]);

  const settled = agent.historyReady && (agent.messages.length === 0 || messages.length > 0);
  const count = projected.list.length;
  const earlier = useMemo<EarlierMessagesState>(
    () => ({ hasOlder: agent.hasOlder, loadingOlder: agent.loadingOlder, loadOlder, count, settled }),
    [agent.hasOlder, agent.loadingOlder, loadOlder, count, settled],
  );

  const send = useCallback(
    async (text: string, images: AskImage[] = []) => {
      try {
        await sendMessage(text, images.length ? { images } : undefined);
      } catch (e) {
        // Someone's Mac is building the app: the proxy says whose.
        const busy = e instanceof FlueApiError && e.status === 409 ? (e.body as { error?: unknown } | null)?.error : null;
        toast.error(typeof busy === "string" ? busy : "The message did not reach the builder. Try again.");
      }
    },
    [sendMessage],
  );
  // What the builder asked and nobody has answered: offered above the
  // message box until it is answered, or put away.
  const ask = useMemo(() => openAsk(everyMessage), [everyMessage]);
  const [dismissedAsk, setDismissedAsk] = useState<string | null>(null);
  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = message.content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n")
        .trim();
      if (text) await send(text);
    },
    [send],
  );

  // While the builder has yet to answer, its reply is held open here, named
  // after the message it answers, so it is drawn once and does not flash
  // (see the mate's chat). From the send, not from when Flue
  // takes the message: in between, a running thread with the owner's
  // message last draws an empty reply of its own and names it afresh on
  // every update, so it faded in again and again until the work began. The
  // sent message keeps its id when Flue takes it, so this reply's name
  // holds. The page's own sign of work still waits for `working`.
  const threadMessages = useMemo<ThreadMessageLike[]>(() => {
    // A reply's run sits under the builder's header, not beside an empty one.
    // The builder's call to put the code on GitHub is drawn as a card for the owner.
    const list = withGitHubCards(runsUnderHeaders(projected.list, "builder", !showReasoning), appId);
    const last = list[list.length - 1];
    if (!isBusy || last?.role !== "user") return list;
    return [
      ...list,
      {
        id: `${last.id}-awaiting`,
        role: "assistant",
        content: [{ type: "data-agent", data: { agent: "builder", working: true } }],
      },
    ];
  }, [projected.list, isBusy, showReasoning, appId]);
  const runtime = useExternalStoreRuntime({
    messages: threadMessages,
    convertMessage: (m: ThreadMessageLike) => m,
    onNew,
    isRunning: isBusy,
  });

  // The run's clock, read inside the interval so render stays pure.
  const [clock, setClock] = useState<{ begin: number; now: number } | null>(null);
  useEffect(() => {
    if (!working) return;
    const begin = Date.now();
    const id = setInterval(() => setClock({ begin, now: Date.now() }), 1000);
    return () => {
      clearInterval(id);
      setClock(null);
    };
  }, [working]);
  const elapsed = clock ? Math.floor((clock.now - clock.begin) / 1000) : 0;
  // A turn that answers the builder's own look at the preview is not a new
  // build, and should not read as one: it is the builder checking its work.
  const lastSaid = [...everyMessage].reverse().find((m) => m.role === "user");
  const polishing = Boolean(lastSaid && isDesignReview(lastSaid));
  const status = !working ? "" : polishing ? "Checking the design and polishing…" : liveStatus(messages);

  const stop = async () => {
    try {
      await createFlueClient({ url }).abort();
    } catch {
      toast.error("The builder could not be stopped. Try again.");
    } finally {
      refresh();
    }
  };

  // The person can talk to the builder instead of typing: what they say is
  // sent as their message, and the voice says how it went.
  const openCall = useAction(api.mates.voice.openForApp);
  const appName = useApp(appId)?.app.name ?? "";
  const voice = useVoiceCall(sessionId, {
    instructions: appVoice(appName),
    open: (offer) => openCall({ appId: asAppId(appId), ...offer }),
    before: chatDigest(messages, "Builder"),
    busy: isBusy,
    step: status,
    reply: latestReply(messages),
    failure: failure ? (failure.reason ?? `The turn ${failure.outcome === "aborted" ? "was stopped" : "failed"}`) : "",
    send: (words) => sendMessage(words),
    stop,
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The Thread's own composer and branch picker stay hidden; type,
          spacing and indents are a mate chat's. */}
      <div
        className={cn(
          "min-h-0 flex-1",
          CHAT_TYPE,
          "[&_[data-slot$=message-group]]:gap-y-4 [&_[data-slot$=assistant-message-content]]:pl-[calc(0.5rem_+_42px)] [&_[data-slot$=thread-viewport]>div]:px-1.5 [&_[data-slot$=assistant-message-root]]:min-h-[34px] [&_.aui-composer-root]:hidden [&_.aui-branch-picker-root]:hidden [&_.aui-thread-viewport-footer]:pb-0",
        )}
      >
        <AgentMetaContext.Provider value={resolveMeta}>
          <AssistantRuntimeProvider runtime={runtime}>
            <ChatPeopleContext.Provider value={people}>
              <AgentBadge />
              <TaskToolUI />
              <MateRunUI />
              <GitHubChatCard />
              {APP_TOOL_UIS.map((ToolUI, i) => (
                <ToolUI key={i} />
              ))}
              <EarlierMessagesContext.Provider value={earlier}>
                <RunStepsContext.Provider value={runContext}>
                <Thread
                  autoFocus={false}
                  components={{
                    ToolGroup: AppToolGroup,
                    ReasoningGroup: ThinkingGroup,
                    ToolFallback: CompactToolFallback,
                    hideWork: !showReasoning,
                    UserHeader: ChatPersonHeader,
                    Welcome: AppBuilderWelcome,
                    Earlier: EarlierMessages,
                  }}
                />
                </RunStepsContext.Provider>
              </EarlierMessagesContext.Provider>
            </ChatPeopleContext.Provider>
          </AssistantRuntimeProvider>
        </AgentMetaContext.Provider>
      </div>

      <div className="space-y-2 p-3 pt-1">
        {failure && (
          <div className="flex items-start gap-2 rounded-xl border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <Warning weight="fill" className="mt-0.5 size-3.5 shrink-0" />
            <span>
              The builder&apos;s last turn {failure.outcome === "aborted" ? "was stopped" : "failed"}
              {failure.reason ? `: ${failure.reason}` : ""}. Send a message to resume; it picks up where it stopped.
            </span>
          </div>
        )}
        {!disabled && ask && ask.id !== dismissedAsk ? (
          <BuilderQuestions
            key={ask.id}
            ask={ask}
            working={isBusy}
            onAnswer={(text) => {
              setDismissedAsk(ask.id);
              void send(text);
            }}
            onDismiss={() => setDismissedAsk(ask.id)}
          />
        ) : null}
        {disabled ? (
          <p className="px-1 pb-1 text-xs text-muted-foreground">The builder is not available for this app.</p>
        ) : (
          <AppBuilderComposer
            appId={appId}
            voice={voice}
            working={
              working ? (
                <div className="flex h-9 items-center gap-2 pr-1.5 pl-2.5 text-xs text-casuro-dark/70">
                  <ThinkingOrb state={orbState(status)} size={20} className="shrink-0" aria-hidden />
                  <ShimmerText className="min-w-0 truncate">{status}</ShimmerText>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{formatElapsed(elapsed)}</span>
                  <button
                    type="button"
                    onClick={() => void stop()}
                    title="Stop this run"
                    className="ml-auto inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 font-medium text-casuro-dark transition-colors hover:bg-black/5"
                  >
                    <Stop className="size-3" weight="fill" />
                    Stop
                  </button>
                </div>
              ) : undefined
            }
            onSend={(text, images) => {
              if (text) voice.typed(text);
              return send(text || "See the attached image(s) for reference.", images);
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The thinking levels a model runs at, lowest first, for the message box's selector. */
const THINKING_LEVELS: EffortLevel[] = THINKING_OPTIONS.map((t) => ({ id: t.id, label: t.label }));

// The composer is a mate's own (Kokonut UI's AI
// Prompt on its soft frame, with the AI Model Selector in its bar): the
// line on top is what the builder is doing while it works and the note on
// Casuro Auto at rest, then the message, attachments, the builder's model
// and how long it thinks, and send.
function AppBuilderComposer({
  appId,
  voice,
  working,
  onSend,
}: {
  appId: string;
  voice: Voice;
  /** Drawn on top of the box while the builder works. */
  working: ReactNode;
  onSend: (text: string, images: AskImage[]) => Promise<void>;
}) {
  const choice = useQuery(api.microApps.builderModel.choice, { appId: asAppId(appId) });
  const setChoice = useMutation(api.microApps.builderModel.setChoice);
  const model = choice?.model;
  const thinkingLevel: ThinkingOption = choice?.thinkingLevel ?? "low";
  const models = useMemo(
    () =>
      (choice?.options ?? []).map((option) => {
        const provider = option.provider ?? option.id.split("/")[0];
        return {
          id: option.id,
          name: option.label,
          efforts: THINKING_LEVELS,
          maker: providerName(provider),
          older: option.older,
          icon: <ProviderLogo provider={provider} size={opticalSize(provider, 14)} className="shrink-0" />,
        };
      }),
    [choice?.options],
  );
  const autoModel = models.find((m) => m.id === CASURO_AUTO);
  // A pick shows at once, and is let go when the app's record has it.
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const choose = async (next: ModelSelection) => {
    if (picked) return;
    const level = THINKING_OPTIONS.find((t) => t.id === next.effort)?.id;
    setPicked(next);
    try {
      await setChoice({
        appId: asAppId(appId),
        ...(next.model !== model ? { model: next.model } : {}),
        ...(level && level !== thinkingLevel ? { thinkingLevel: level } : {}),
      });
    } catch (e) {
      toast.error(errorMessage(e, "Could not change the model."));
    } finally {
      setPicked(null);
    }
  };

  const calling = voice.state !== "off";
  return (
    <AIComposer
      // The line on top: what the builder is doing while it works, the
      // note on Casuro Auto and a way onto it at rest.
      header={
        (calling && (
          <>
            <CallLines voice={voice} />
            {working}
          </>
        )) ||
        (voice.problem && (
          <div className="flex min-h-9 items-center px-3 py-2 text-xs text-destructive">{voice.problem}</div>
        )) ||
        working ||
        (autoModel ? (
          <ComposerNote
            icon={autoModel.icon}
            text={`${autoModel.name} picks the best model for each message`}
            action="Use it"
            inUse={model === autoModel.id}
            onAction={() => void choose({ model: autoModel.id, effort: thinkingLevel })}
          />
        ) : undefined)
      }
      headerKey={calling ? "call" : voice.problem ? "problem" : working ? "working" : "note"}
      beforeSend={<VoiceButton voice={voice} />}
      accept="image/*"
      modelSelector={
        !calling && // the call's controls take its place
        models.length > 0 &&
        model && (
          <AIModelSelector
            models={models}
            value={picked ?? { model, effort: thinkingLevel }}
            onChange={(next) => void choose(next)}
          />
        )
      }
      label="Message the builder"
      placeholder="Message the builder"
      // Sending never waits for the builder: a message sent mid-run joins
      // the run at its next step, so the box never holds the next one back.
      onSubmit={async ({ text, files }) => {
        const images = await Promise.all(files.filter((file) => file.type.startsWith("image/")).map(readAskImage));
        void onSend(text.trim(), images);
      }}
    />
  );
}
