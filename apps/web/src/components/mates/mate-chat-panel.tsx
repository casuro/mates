"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { motion, useReducedMotion } from "motion/react";
import { createFlueClient } from "@flue/sdk";
import {
  AssistantRuntimeProvider,
  makeAssistantToolUI,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
  useAuiState,
  useMessagePartText,
} from "@assistant-ui/react";
import { ThinkingOrb } from "thinking-orbs";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { Thread, ThreadHistorySkeleton } from "@/components/assistant-ui/elements/thread.aui";
import {
  ActivityContext,
  AgentBadge,
  AgentMetaContext,
  projectAgentTranscript,
  useThrottledValue,
  type AgentMetaResolver,
  type PhosphorIcon,
} from "@/components/agent-thread/agent-thread";
import {
  CHAT_TYPE,
  CompactToolFallback,
  ThinkingGroup,
  ToolRow,
  orbState,
  makeToolGroup,
  type ToolRowSpec,
} from "@/components/agent-thread/chat-parts";
import { formatElapsed, settlementReason } from "@/lib/mate-chat/tool-facts";
import { EarlierMessages, EarlierMessagesContext, type EarlierMessagesState } from "@/components/agent-thread/earlier-messages";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { cn } from "@/lib/utils";
import { useFlueConversation } from "@/hooks/use-flue-conversation";
import { BILLING_PATH } from "@/lib/account-selection";
import { takePendingAsk } from "@/lib/mate-pending-ask";
import {
  ArrowLeft,
  Browsers,
  CalendarCheck,
  CalendarX,
  Cursor,
  FileText,
  Globe,
  GraduationCap,
  Keyboard,
  ListBullets,
  MagnifyingGlass,
  MouseScroll,
  PencilSimple,
  FinnTheHuman,
  LockSimple,
  ShareNetwork,
  SquaresFour,
  Stop,
  Terminal,
  Timer,
  Warning,
  ImageSquare,
} from "@phosphor-icons/react/ssr";
import { MateAvatar, mateInk } from "./mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { characterOf } from "./clip-mascot";
import { useOwnAvatar } from "./own-face";
import { ClipMateStatus, MateWorking } from "./mate-working";
import { InlinePicturesContext, Pictures, ratioOf, surfaceOf, type ReplyPicture } from "@/components/ai/generated-picture";
import { pendingPictures, type PendingPicture } from "./pending-pictures";
import { TextWithRefs, inkOf, type ChannelRef, type Mentionable } from "./channel-mentions";
import { Face } from "./channel-face";
import { CitedReply, picturesIn } from "./citations";
import { useMarkdownWithChips } from "./reply-chips";
import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import { parsePrincipal } from "../../../convex/lib/mateChannels";
import { answersOnly, applyEdits, editTurn } from "@/lib/mate-chat/transcript";
import { loadedSince, macOf, withMacItems } from "@/lib/mate-chat/mac-items";
import type { MacMessageData } from "@/lib/mate-chat/project-transcript";
import { sendKeys } from "@/lib/mate-chat/send-keys";
import { ChatApprovals } from "./mate-approvals";
import { RequestProgress } from "./mate-requests";
import {
  MATE_TOOL_LABELS,
  mateLiveStatus,
  mateToolDetail,
  withoutOtherChannels,
  type MateTool,
} from "@/lib/mate-chat/mate-activity";
import { CallLines, VoiceButton } from "./voice-button";
import { useMacItems } from "@/hooks/use-mac-items";
import { useVoiceCall } from "@/hooks/use-voice-call";
import { mateVoice } from "@/lib/mate-chat/voice-call";
import { chatDigest, latestReply } from "@/lib/mate-chat/voice-chat";
import AIComposer, { ComposerNote, type ComposerTrigger } from "@/components/kokonutui/ai-composer";
import { AppChatCard, withAppCards } from "./app-chat-card";
import { onFill } from "@/lib/mate-chat/fill";
import { ShareChatCard, withShareCard } from "./share-chat-card";
import { OutsideChatCard, withOutsideCards } from "./outside-chat-card";
import { MateRunUI, RunStepsContext } from "./mate-run";
import type { RunStep } from "@/lib/run-lanes";
import AIModelSelector, { type EffortLevel, type ModelSelection } from "@/components/kokonutui/ai-model-selector";
import { ProviderLogo, opticalSize, providerName } from "@/components/ai/provider-logo";
import { DEFAULT_MATE_MODEL } from "../../../convex/mates/defaults";
import { CASURO_AUTO } from "../../../convex/lib/ai/routing";
import { THINKING_OPTIONS } from "@/components/panel/agent-visuals";

/** The thinking levels a pinned model runs at, lowest first, for the message box's selector. */
const THINKING_LEVELS: EffortLevel[] = THINKING_OPTIONS.map((t) => ({ id: t.id, label: t.label }));

// A mate's conversation, in the agents' thread design: the mate speaks
// under its badge with its tool activity beneath (files, commands, and
// every browser step). The conversation is reached through the app's own
// origin (src/app/api/flue/mates), which authorizes the owner and holds the
// Flue credentials.

export function mateConversationUrl(mateId: string): string {
  return `/api/flue/mates/${mateId}`;
}

// ---------------------------------------------------------------------------
// Tool activity rows. The browser steps are the mate's work; they read as a
// narrated trail rather than a log.

// The words for each tool are shared with the iPhone app
// (lib/mate-chat/mate-activity); the icons are this app's own. A tool given
// words without an icon here does not compile.
const TOOL_ICONS: Record<MateTool, PhosphorIcon> = {
  write: PencilSimple,
  edit: PencilSimple,
  read: FileText,
  bash: Terminal,
  grep: MagnifyingGlass,
  glob: MagnifyingGlass,
  browser_open: Globe,
  browser_look: Browsers,
  browser_click: Cursor,
  browser_type: Keyboard,
  browser_press: Keyboard,
  browser_scroll: MouseScroll,
  browser_wait: Timer,
  browser_back: ArrowLeft,
  browser_tabs: Browsers,
  schedule_routine: CalendarCheck,
  list_routines: ListBullets,
  cancel_routine: CalendarX,
  generate_image: ImageSquare,
  list_apps: SquaresFour,
  app_details: SquaresFour,
  build_app: SquaresFour,
  change_app: SquaresFour,
  manage_app: SquaresFour,
  lesson_list: GraduationCap,
  lesson_read: GraduationCap,
  lesson_write: GraduationCap,
  share_copy_read: ShareNetwork,
  share_copy_write: ShareNetwork,
};

const TOOL_ROWS: Record<string, ToolRowSpec> = Object.fromEntries(
  (Object.keys(MATE_TOOL_LABELS) as MateTool[]).map((tool) => [tool, { icon: TOOL_ICONS[tool], ...MATE_TOOL_LABELS[tool] }]),
);

const MateToolGroup = makeToolGroup(TOOL_ROWS);

const MATE_TOOL_UIS = Object.keys(TOOL_ROWS).map((toolName) =>
  makeAssistantToolUI<Record<string, unknown>, unknown>({
    toolName,
    render: ({ args, result, isError }) => (
      <ToolRow
        toolName={toolName}
        args={args ?? {}}
        result={result}
        isError={Boolean(isError)}
        row={TOOL_ROWS[toolName]}
        detail={mateToolDetail(toolName, args ?? {})}
      />
    ),
  })
);

const EMPTY_ACTIVITY: never[] = [];

// The pictures of the latest turn: being made, or made. A reply's pictures
// sit above its text, in the place held for them from the start, and the
// text arrives underneath, so a picture is drawn once. Before the reply
// has any text they are in the thread's working slot, which is the same
// place. Both are memoized components, so they read this context.
const PendingPicturesContext = createContext<{ pictures: PendingPicture[]; underText: boolean }>({ pictures: [], underText: false });

const asReplyPicture = ({ id, aspectRatio, url, prompt }: PendingPicture): ReplyPicture => ({ id, ratio: ratioOf(aspectRatio), url, caption: prompt });

/** The latest turn's pictures, while its reply has no text yet. */
function PicturesAtWork() {
  const { pictures, underText } = useContext(PendingPicturesContext);
  return <Pictures pictures={underText ? [] : pictures.map(asReplyPicture)} />;
}

/**
 * A reply's pictures, above its text: the ones its own Markdown carries,
 * and, on the newest reply, the ones still on their way. One made this
 * turn keeps the surface it was made on (surfaceOf), so nothing is
 * redrawn when the text catches up with it.
 */
function ReplyPictures({ mateId }: { mateId: Id<"mates"> }) {
  const { text } = useMessagePartText();
  const isLast = useAuiState((s) => s.message.isLast);
  const { pictures, underText } = useContext(PendingPicturesContext);
  const inText = useMemo(() => picturesIn(text), [text]);
  // What each was made from, for the caption under the open picture, and
  // its size, so it holds its own shape before it has loaded. The same
  // question the reply's sources ask (CitedReply), answered once.
  const details = useQuery(api.mates.images.details, inText.length > 0 ? { mateId, urls: inText.map((picture) => picture.url) } : "skip");
  const all = useMemo(() => {
    const byUrl = new Map((details ?? []).map((detail) => [detail.url, detail]));
    const coming = isLast && underText ? pictures.map(asReplyPicture) : [];
    const held = new Set(coming.map((picture) => picture.url));
    const carried = inText
      .filter(({ url }) => !held.has(url))
      .map(({ url, alt }) => {
        const detail = byUrl.get(url);
        return { id: surfaceOf(url), ratio: detail?.width && detail.height ? detail.width / detail.height : 1, url, alt, caption: detail?.prompt ?? alt };
      });
    // In the order made: a turn's own first, which is also the text's order.
    return [...coming, ...carried].filter((picture, index, list) => list.findIndex((other) => other.id === picture.id) === index);
  }, [inText, details, isLast, underText, pictures]);
  return <Pictures pictures={all} />;
}

const macData = (message: { metadata?: { custom?: Record<string, unknown> } }) =>
  message.metadata?.custom as Partial<MacMessageData> | undefined;

/** Which Mac a run of messages was said on, above the first of them. */
function OnMac() {
  const mac = useAuiState((s) => {
    const said = macData(s.message);
    return said?.opensRun ? said.mac : undefined;
  });
  const own = useAuiState((s) => s.message.role === "user");
  if (!mac) return null;
  return <p className={cn("text-xs text-muted-foreground", own ? "col-span-full text-right" : "mb-1")}>On {mac}</p>;
}

// The chat fills the page when the sidebar and the mate's screen are both
// closed; past this (Tailwind's max-w-3xl, the column ChatGPT reads in)
// lines get too long to read, so the messages and the composer stay a
// centred column.
const CHAT_MAX_WIDTH = "48rem";

export function MateChatPanel({
  mate,
  onBusyChange,
}: {
  mate: Doc<"mates">;
  onBusyChange?: (busy: boolean) => void;
}) {
  const billingPath = BILLING_PATH;
  const filling = useCallback((take: (words: string) => void) => onFill(mate._id, take), [mate._id]);
  const url = mateConversationUrl(mate._id);
  // Server-sent updates over one long-lived connection through the proxy,
  // and the history a page at a time: a mate's whole history outgrows what
  // the proxy may answer in one response.
  const agent = useFlueConversation({ url, live: "long-poll" });

  // The mate's clock follows the owner: the zone this browser is in goes
  // to the mate when it differs from the one saved, so the next turn's
  // clock tool and routines run on the owner's time wherever they are.
  // The browser's languages go with it, for the owner's browser identity.
  const followOwnerClock = useMutation(api.mates.index.followOwnerClock);
  const mateId = mate._id;
  const savedTimezone = mate.timezone;
  const savedLocale = mate.locale;
  const savedLanguages = mate.acceptLanguage;
  useEffect(() => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locale = navigator.language;
    const acceptLanguage = navigator.languages.join(",");
    if (timezone && (timezone !== savedTimezone || locale !== savedLocale || acceptLanguage !== savedLanguages)) {
      void followOwnerClock({ mateId, timezone, locale, acceptLanguage }).catch(() => undefined);
    }
  }, [followOwnerClock, mateId, savedTimezone, savedLocale, savedLanguages]);
  // Whether a send would be refused for credits (mates.index.spendStanding).
  const standing = useQuery(api.mates.index.spendStanding, { mateId: mate._id });
  // The channels this mate is in: "#" offers them in the composer, and a
  // message that names one shows it as a chip.
  const channels = useQuery(api.mates.channels.forMate, { mateId: mate._id });
  // Who "@" offers: the people in the org, your other mates, and the mates
  // others let the org find. A message that names one shows their chip.
  const people = useQuery(api.mates.directory.people, { organizationId: mate.organizationId });
  const cards = useQuery(api.mates.directory.find, { organizationId: mate.organizationId });
  const myMates = useQuery(api.mates.index.list, { organizationId: mate.organizationId });
  const members = useMemo<Mentionable[]>(() => {
    const mine = (myMates ?? []).filter((m) => m._id !== mate._id);
    const mineIds = new Set<string>(mine.map((m) => m._id));
    return [
      ...(people ?? []).map((p) => ({ id: p.principalId, name: p.name, kind: "user" as const, you: false, about: p.email })),
      ...mine.map((m) => ({
        id: m._id as string,
        name: m.name,
        kind: "agent" as const,
        you: false,
        look: { color: m.color, shape: m.shape, avatar: avatarOf(m) },
        about: "Your mate",
      })),
      ...(cards ?? [])
        .filter((card) => {
          const parsed = parsePrincipal(card.agentId);
          return !(parsed?.kind === "agent" && (mineIds.has(parsed.mateId) || parsed.mateId === mate._id));
        })
        .map((card) => ({ id: card.agentId, name: card.name, kind: "agent" as const, you: false, about: card.description || "A mate" })),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }, [people, cards, myMates, mate._id]);
  const chips = useMarkdownWithChips(channels ?? [], members);
  const AssistantText = useMemo(
    () =>
      function AssistantText() {
        // Web links read as citation chips, with the reply's sources listed beneath it.
        return (
          <CitedReply mateId={mate._id}>
            <ReplyPictures mateId={mate._id} />
            <InlinePicturesContext.Provider value={false}>
              <MarkdownText {...chips} />
            </InlinePicturesContext.Provider>
          </CitedReply>
        );
      },
    [chips, mate._id],
  );
  const UserText = useMemo(
    () =>
      function UserText({ text }: { text: string }) {
        return (
          <p className="whitespace-pre-wrap">
            <TextWithRefs text={text} channels={channels ?? []} members={members} onMuted />
          </p>
        );
      },
    [channels, members],
  );

  // Busy while the newest submission is unsettled: a browser task spends
  // its time in tool calls with no text, and a reload would otherwise show
  // it as idle.
  const lastMessage = agent.messages[agent.messages.length - 1];
  const unsettled =
    lastMessage?.submissionId !== undefined &&
    !agent.settlements.some((s) => s.submissionId === lastMessage.submissionId);
  const isBusy = agent.status === "submitted" || agent.status === "streaming" || unsettled;
  useEffect(() => onBusyChange?.(isBusy), [isBusy, onBusyChange]);

  const lastSettlement = agent.settlements[agent.settlements.length - 1];
  const failure =
    !isBusy && lastSettlement && lastSettlement.outcome !== "completed"
      ? { outcome: lastSettlement.outcome, reason: settlementReason(lastSettlement.error) }
      : null;

  const messages = useThrottledValue(agent.messages, 300);

  // A routine can start the conversation while nobody is looking; while it
  // is absent, re-check every few seconds so the thread shows up on its own.
  const reduceMotion = useReducedMotion();

  const absent = agent.historyReady && agent.messages.length === 0;
  const { refresh } = agent;
  useEffect(() => {
    if (!absent) return;
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, [absent, refresh]);

  const avatar = useOwnAvatar(mate);
  const resolveMeta: AgentMetaResolver = useMemo(
    () => () => ({
      icon: FinnTheHuman as PhosphorIcon,
      bg: "bg-emerald-100 dark:bg-emerald-900/40",
      fg: "text-emerald-600 dark:text-emerald-400",
      ink: mateInk(mate.color),
      shape: mate.shape || undefined,
      avatar,
      compact: !mate.showReasoning,
      name: mate.name,
      role: "Assistant",
    }),
    [mate.name, mate.color, mate.shape, avatar, mate.showReasoning]
  );

  // A conversation held on Telegram or Slack stays there
  // (lib/mate-chat/mate-activity).
  const webOnly = useMemo(() => withoutOtherChannels(messages), [messages]);

  // What was said to the mate on its owner's Macs, drawn by when it was
  // said (lib/mate-chat/mac-items). For the thread only: what the mate is
  // doing is read from its own conversation.
  const macs = useMacItems(mateId, useMemo(() => loadedSince(messages), [messages]));

  // The owner's edits redraw the conversation as if it had gone their way
  // (lib/mate-chat/transcript): an edited message and what followed it give way to
  // the edit and the reply to it.
  // With Show reasoning off, a reply is just its answer.
  const olderThere = agent.hasOlder;
  const edited = useMemo(() => {
    const here = withMacItems(applyEdits(webOnly), macs.items, { loaded: messages, hasOlder: olderThere });
    return mate.showReasoning ? here : answersOnly(here);
  }, [webOnly, messages, macs.items, olderThere, mate.showReasoning]);

  const projected = useMemo(
    () =>
      projectAgentTranscript(edited, {
        leadKey: "mate",
        includeToolCalls: true,
        // Not visibleOnly: a message mid-stream is not stamped visible yet,
        // and it must show while the mate works. Hidden ones are dropped
        // regardless; system advisories are not assistant messages.
        visibleOnly: false,
        leadWorking: isBusy,
        // A message sent mid-run shows where the mate read it (the mate's
        // delivery part, apps/agents/flue/src/joined-deliveries.ts).
        deliveryPart: "delivery",
        workHidden: !mate.showReasoning,
        // A reply's helpers are drawn together, as lanes (./mate-run).
        runs: true,
        dataFor: (key, { working, message }) => {
          // Said on a Mac, on that Mac's own model.
          if (macOf(message) !== null) return { agent: key };
          const ran = message.metadata?.mateModel;
          // A mate on the router shows the router; the model each turn
          // actually ran on is in the Spend tab, where it is the point.
          const onRouter = mate.model?.startsWith("casuro/");
          return {
            agent: key,
            ...(working !== undefined ? { working } : {}),
            model: onRouter ? mate.model : typeof ran === "string" ? ran : mate.model,
            ...(onRouter ? { modelName: "Auto-mate" } : {}),
          };
        },
      }),
    [edited, isBusy, mate.model, mate.showReasoning]
  );

  // What the mate and its helpers did, step by step, for the lanes of a
  // reply that launched helpers (./mate-run). Flue
  // records it; it is read once when the chat holds such a reply, and every
  // couple of seconds while the mate works.
  const [runSteps, setRunSteps] = useState<RunStep[]>([]);
  const hasHelpers = useMemo(
    () => messages.some((m) => m.role === "assistant" && m.parts.some((part) => part.type === "dynamic-tool" && part.toolName === "task")),
    [messages],
  );
  useEffect(() => {
    if (!hasHelpers) return;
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
  }, [hasHelpers, isBusy, url]);
  const runContext = useMemo(() => ({ steps: runSteps, leadName: mate.name }), [runSteps, mate.name]);

  // Ready to show once the history is in and the throttled transcript the
  // thread renders from has caught up with it. On history alone there was
  // a render with the history in but the transcript still empty, which
  // drew the new-chat welcome for a moment before the messages. A newest
  // page can hold nothing this window shows (system notes, a Slack
  // exchange); older pages are read until something does or the start is in.
  const settled = agent.historyReady && (agent.messages.length === 0 || messages.length > 0);
  const { hasOlder: hasOlderItems, loadOlder: loadOlderItems } = macs;
  const { loadOlder: loadOlderMessages } = agent;
  const hasOlder = olderThere || hasOlderItems;
  const loadingOlder = agent.loadingOlder || macs.loadingOlder;
  // The conversation's own pages first: they say how far back the Macs' go.
  const loadOlder = useCallback(
    (): Promise<unknown> => (olderThere ? loadOlderMessages() : loadOlderItems()),
    [olderThere, loadOlderMessages, loadOlderItems],
  );
  const historyReady = settled && macs.ready && (projected.list.length > 0 || !hasOlder);

  const count = projected.list.length;
  const earlier = useMemo<EarlierMessagesState>(
    () => ({ hasOlder, loadingOlder, loadOlder, count, settled }),
    [hasOlder, loadingOlder, loadOlder, count, settled],
  );

  const { sendMessage: sendToMate } = agent;

  // A message the owner sends is scrolled to once it is in the thread. It
  // comes back from Flue rather than being drawn as it is sent, so the
  // thread's own anchoring for its composer's sends does not always catch
  // it, and the owner was left above it with a scroll-down button.
  const threadBox = useRef<HTMLDivElement>(null);
  const userCount = projected.list.filter((m) => m.role === "user" && !macData(m)?.mac).length;
  const userCountNow = useRef(userCount);
  const sentFrom = useRef<number | null>(null);
  useEffect(() => {
    userCountNow.current = userCount;
    if (sentFrom.current === null || userCount <= sentFrom.current) return;
    sentFrom.current = null;
    const frame = requestAnimationFrame(() => {
      const sent = Array.from(threadBox.current?.querySelectorAll('[data-slot="aui_user-message-root"]') ?? []).at(-1);
      sent?.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [userCount, reduceMotion]);
  // Each message goes with a key of its own, and with the same one when it
  // did not get through and is sent again (lib/mate-chat/send-keys).
  const [keys] = useState(() => sendKeys(() => crypto.randomUUID()));
  const inChat = useRef(agent.messages);
  useEffect(() => {
    inChat.current = agent.messages;
  }, [agent.messages]);
  const sendMessage = useCallback(
    (text: string, options?: Parameters<typeof sendToMate>[1]) => {
      sentFrom.current = userCountNow.current;
      return keys.send(text, options?.images ?? [], inChat.current, (idempotencyKey) => sendToMate(text, { ...options, idempotencyKey }));
    },
    [keys, sendToMate],
  );

  // Arriving from the quick-create box: whatever was typed there is this
  // conversation's first message. Sent once, then taken off the URL so a
  // reload does not ask again.
  const asked = useRef(false);
  useEffect(() => {
    // "idle" is the hook's connected-and-waiting state; sending while it is
    // still connecting drops the message.
    if (asked.current || agent.status !== "idle") return;
    // An ask that carries images waited in memory, not in the address.
    const carried = takePendingAsk(mateId);
    if (carried) {
      asked.current = true;
      void sendMessage(carried.text, { images: carried.images });
      return;
    }
    const url = new URL(window.location.href);
    const ask = url.searchParams.get("ask");
    if (!ask) return;
    asked.current = true;
    url.searchParams.delete("ask");
    window.history.replaceState({}, "", url.pathname + url.search);
    void sendMessage(ask);
  }, [agent.status, mateId, sendMessage]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = message.content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n")
        .trim();
      if (text) await sendMessage(text);
    },
    [sendMessage]
  );
  // Editing any of the owner's messages: sent as a turn that replaces it.
  // One at a time, and only while the mate is free: it can take a new turn
  // only once it has finished the one it is on.
  const onEdit = useCallback(
    async (message: AppendMessage) => {
      const text = message.content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n")
        .trim();
      if (!text || !message.sourceId || message.sourceId.startsWith("mac:")) return;
      if (isBusy) {
        toast.error(`Let ${mate.name} finish, or stop it, before editing a message`);
        return;
      }
      await sendMessage(editTurn(message.sourceId, text));
    },
    [isBusy, mate.name, sendMessage]
  );
  // Trying a reply again: the owner's message it answered, resent for a
  // fresh answer. A reply arrives as several messages (one per step), so
  // the one before it may be an earlier step; the owner's is further back.
  const onReload = useCallback(
    async (parentId: string | null) => {
      if (isBusy) return;
      const list = projected.list;
      let i = parentId ? list.findIndex((m) => m.id === parentId) : list.length - 1;
      while (i >= 0 && (list[i].role !== "user" || macData(list[i])?.mac)) i -= 1;
      const asked = list[i];
      if (!asked?.id) return;
      const text =
        typeof asked.content === "string"
          ? asked.content
          : asked.content
              .flatMap((p) => (p.type === "text" ? [p.text] : []))
              .join("\n")
              .trim();
      if (text) await sendMessage(editTurn(asked.id, text, "retry"));
    },
    [isBusy, projected.list, sendMessage]
  );
  // While the mate has yet to answer (its computer is waking, the model
  // has not started), the thread's last message is the owner's, and a
  // running thread then draws an empty reply of its own to hold the place.
  // It names that reply afresh every time the transcript is handed over,
  // which is several times a second while the run is live, so the reply
  // was torn down and faded in again each time: the chat flickered until
  // the mate spoke. The reply is given here instead, named after the
  // message it answers, so it is drawn once and stays until the mate's own
  // takes its place.
  const threadMessages = useMemo<ThreadMessageLike[]>(() => {
    // Each app the mate dealt with, and each job it gave an outside agent,
    // is drawn under the reply that did.
    const list = withShareCard(withOutsideCards(withAppCards(projected.list)), { mateId, name: mate.name });
    const last = list[list.length - 1];
    if (!isBusy || !last || (last.role !== "user" && !macData(last)?.mac)) return list;
    const onRouter = mate.model?.startsWith("casuro/");
    return [
      ...list,
      {
        id: `${last.id}-awaiting`,
        role: "assistant",
        content: [
          {
            type: "data-agent",
            data: { agent: "mate", working: true, model: mate.model, ...(onRouter ? { modelName: "Auto-mate" } : {}) },
          },
        ],
      },
    ];
  }, [projected.list, isBusy, mate.model, mateId, mate.name]);
  const runtime = useExternalStoreRuntime({
    messages: threadMessages,
    convertMessage: (m: ThreadMessageLike) => m,
    onNew,
    onEdit,
    onReload,
    isRunning: isBusy,
  });

  // Run progress: a live timer and a stop button, so a wedged run is never
  // a dead end.
  const [clock, setClock] = useState<{ begin: number; now: number } | null>(null);
  useEffect(() => {
    if (!isBusy) return;
    const begin = Date.now();
    const id = setInterval(() => setClock({ begin, now: Date.now() }), 1000);
    return () => {
      clearInterval(id);
      setClock(null);
    };
  }, [isBusy]);
  const elapsed = clock ? Math.floor((clock.now - clock.begin) / 1000) : 0;
  const status = isBusy ? mateLiveStatus(messages, mate.name) : "";
  // Pictures on their way, from the first turn this page saw live: a reply
  // goes on being typed out after its turn has ended, so they outlive it.
  // An older conversation, just opened, has none.
  const [sawLive, setSawLive] = useState(false);
  if (isBusy && !sawLive) setSawLive(true);
  const livePictures = useMemo(() => {
    const last = messages[messages.length - 1];
    const underText = last?.role === "assistant" && last.parts.some((part) => part.type === "text" && part.text.trim().length > 0);
    return { pictures: sawLive ? pendingPictures(messages) : [], underText };
  }, [sawLive, messages]);

  // The mate's model, picked in the message box: the models this
  // organisation may use, each with its maker's mark.
  const freshOptions = useQuery(api.mates.index.modelOptions, {
    organizationId: mate.organizationId,
    ...(mate.model ? { current: mate.model } : {}),
  });
  // The list is asked for again when the model changes; the one in hand
  // stays up meanwhile, or the selector would close under the pick.
  const [heldOptions, setHeldOptions] = useState(freshOptions);
  if (freshOptions && freshOptions !== heldOptions) setHeldOptions(freshOptions);
  const modelOptions = freshOptions ?? heldOptions;
  const updateMate = useMutation(api.mates.index.update);
  const model = mate.model ?? DEFAULT_MATE_MODEL;
  const models = useMemo(
    () =>
      (modelOptions ?? []).map((option) => {
        const provider = option.provider ?? option.id.split("/")[0];
        return {
          id: option.id,
          name: option.label,
          // Auto-mate picks the model and how long it thinks; a pinned
          // model thinks at the level its owner sets.
          efforts: option.id === CASURO_AUTO ? [] : THINKING_LEVELS,
          maker: providerName(provider),
          older: option.older,
          icon: <ProviderLogo provider={provider} size={opticalSize(provider, 14)} className="shrink-0" />,
        };
      }),
    [modelOptions],
  );
  const thinkingLevel = mate.thinkingLevel ?? "low";
  // One pick from the selector: a model, a thinking level, or both.
  // A pick shows at once, and is let go when the mate's record has it.
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const chooseSelection = async (next: ModelSelection) => {
    const patch = {
      ...(next.model !== model ? { model: next.model } : {}),
      ...(next.effort && next.effort !== thinkingLevel ? { thinkingLevel: next.effort } : {}),
    };
    if (Object.keys(patch).length === 0) return;
    setPicked(next);
    try {
      await updateMate({ mateId: mate._id, ...patch });
    } catch (e) {
      toast.error(e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not change the model");
    } finally {
      setPicked(null);
    }
  };
  const autoModel = models.find((m) => m.id === CASURO_AUTO);
  const chooseModel = async (name: string) => {
    const next = models.find((m) => m.name === name)?.id;
    if (!next || next === model) return;
    try {
      await updateMate({ mateId: mate._id, model: next });
    } catch (e) {
      toast.error(e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not change the model");
    }
  };

  const handleStop = async () => {
    try {
      await createFlueClient({ url }).abort();
    } finally {
      agent.refresh();
    }
  };

  // The owner can talk to the mate instead of typing: what they say is sent
  // as their message, and the voice says how it went.
  const openCall = useAction(api.mates.voice.open);
  const voice = useVoiceCall(mate._id, {
    instructions: mateVoice(mate.name),
    open: (offer) => openCall({ mateId: mate._id, ...offer }),
    before: chatDigest(agent.messages, mate.name),
    busy: isBusy,
    step: status,
    reply: latestReply(agent.messages),
    failure: failure ? (failure.reason ?? `The turn ${failure.outcome === "aborted" ? "was stopped" : "failed"}`) : "",
    send: (words) => sendMessage(words),
    stop: handleStop,
  });
  const calling = voice.state !== "off";

  // In the answers-only view the mate itself, busy, is what shows it is
  // working: beneath what it is writing, in place of the thread's dot, with
  // no name beside it (./mate-working).
  // A mate that is a character, or has its own avatar, is at work on the status line above the
  // composer (ClipMateStatus, below), not under its reply. Its Working
  // draws nothing, which still takes the place of the thread's dot.
  const onStatusLine = avatar !== null || characterOf(mate.shape) !== null;
  const Working = useMemo(
    () =>
      function Working() {
        // A picture on its way holds its place under the reply; a character
        // works on the status line above the prompt instead of here.
        return (
          <>
            <PicturesAtWork />
            {onStatusLine ? null : <MateWorking name={mate.name} shape={mate.shape} avatar={avatar} />}
          </>
        );
      },
    [onStatusLine, mate.name, mate.shape, avatar],
  );

  const Welcome = useMemo(
    () =>
      function MateWelcome() {
        return (
          <div className="mb-8 flex flex-col items-center px-4 text-center">
            <MateAvatar name={mate.name} shape={mate.shape} avatar={avatar} size={64} frozen={false} />
            <h1 className="mt-4 text-xl font-medium text-casuro-dark">Tell {mate.name} what to do</h1>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {[
                "Introduce yourself and what you can do",
                "Open Google Calendar so I can log you in",
                "Find three events worth going to this weekend",
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void sendMessage(suggestion)}
                  className="cursor-pointer rounded-full border border-border/60 px-3.5 py-1.5 text-sm text-foreground transition-colors hover:bg-muted"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        );
      },
    [mate.name, mate.shape, avatar, sendMessage]
  );

  // What the status line says while the mate works; what stands at its left differs by mascot.
  const statusWords = (
    <>
      <ShimmerText className="truncate">{status}</ShimmerText>
      <span className="shrink-0 tabular-nums text-muted-foreground/60">{formatElapsed(elapsed)}</span>
      <button
        onClick={handleStop}
        className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 hover:bg-muted hover:text-foreground"
        title="Stop this run"
      >
        <Stop className="size-3" weight="fill" />
        Stop
      </button>
    </>
  );

  // What the mate is doing now, for how long, and the way to stop it. A
  // character shows this on its own line above the box instead.
  const working = isBusy && !onStatusLine && (
    <div className="flex h-9 items-center gap-2 pr-1.5 pl-2.5 text-xs text-casuro-dark/70">
      <ThinkingOrb state={orbState(status)} size={20} className="shrink-0" aria-hidden />
      <ShimmerText className="min-w-0 truncate">{status}</ShimmerText>
      <span className="shrink-0 tabular-nums text-muted-foreground">{formatElapsed(elapsed)}</span>
      <button
        type="button"
        onClick={handleStop}
        title="Stop this run"
        className="ml-auto inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 font-medium text-casuro-dark transition-colors hover:bg-casuro-dark/5"
      >
        <Stop className="size-3" weight="fill" />
        Stop
      </button>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The Thread's own composer and branch picker stay hidden: the
          composer below carries attachments. The owner's bubbles are
          casuro-muted with dark text and a small radius. */}
      {/* Until the history arrives the thread would read as a new chat and
          show the welcome, which the messages then replace in one frame.
          So a skeleton holds the space while it loads, and once the history
          is in (and the transcript has caught up) it goes at once and the
          conversation, or the welcome when there is none, fades in alone:
          a crossfade showed the skeleton and the welcome on top of each
          other. The thread jumps to the latest message while still hidden,
          so no scroll shows. */}
      <div className="relative min-h-0 flex-1">
        {!historyReady && (
          <div className="pointer-events-none absolute inset-0 z-10 bg-background">
            <div className="mx-auto w-full px-4 pt-4" style={{ maxWidth: CHAT_MAX_WIDTH }}>
              <ThreadHistorySkeleton />
            </div>
          </div>
        )}
      <motion.div
        ref={threadBox}
        initial={false}
        animate={historyReady ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
        transition={reduceMotion ? { duration: 0 } : { duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        className={cn("h-full", CHAT_TYPE, "[&_.aui-composer-root]:hidden [&_.aui-branch-picker-root]:hidden [&_.aui-thread-viewport-footer]:pb-0 [&_.aui-user-message-content]:rounded-xl [&_.aui-user-message-content]:bg-casuro-muted [&_.aui-user-message-content]:px-4 [&_.aui-user-message-content]:py-2.5 [&_.aui-user-message-content]:text-casuro-dark")}
      >
        <AgentMetaContext.Provider value={resolveMeta}>
          <ActivityContext.Provider value={EMPTY_ACTIVITY}>
            <AssistantRuntimeProvider runtime={runtime}>
              <AgentBadge />
              <MateRunUI />
              <AppChatCard />
              <ShareChatCard />
              <OutsideChatCard />
              {MATE_TOOL_UIS.map((ToolUI, i) => (
                <ToolUI key={i} />
              ))}
              <EarlierMessagesContext.Provider value={earlier}>
               <PendingPicturesContext.Provider value={livePictures}>
                <RunStepsContext.Provider value={runContext}>
                  <Thread
                    autoFocus={false}
                    maxWidth={CHAT_MAX_WIDTH}
                    components={{
                      ToolGroup: MateToolGroup,
                      ReasoningGroup: ThinkingGroup,
                      ToolFallback: CompactToolFallback,
                      Welcome,
                      hideWork: !mate.showReasoning,
                      Working: mate.showReasoning ? undefined : Working,
                      messageActions: true,
                      UserText,
                      AssistantText,
                      Above: OnMac,
                      Earlier: EarlierMessages,
                    }}
                  />
                </RunStepsContext.Provider>
               </PendingPicturesContext.Provider>
              </EarlierMessagesContext.Provider>
            </AssistantRuntimeProvider>
          </ActivityContext.Provider>
        </AgentMetaContext.Provider>
      </motion.div>
      </div>

      <div className="mx-auto w-full space-y-2 px-2 pt-1 pb-3 sm:px-4 sm:pb-4" style={{ maxWidth: CHAT_MAX_WIDTH }}>
        {standing && !standing.canSpend && (
          <div className="flex items-start gap-2 rounded-xl border border-casuro-yellow/40 bg-casuro-yellow/15 px-3 py-2 text-xs text-casuro-dark">
            <Warning weight="fill" className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {standing.blockedReason ?? "Out of credits"}. {mate.name} answers again once there are credits:{" "}
              <Link href={billingPath} className="font-semibold underline underline-offset-2">
                Billing
              </Link>
              .
            </span>
          </div>
        )}
        {failure && (
          <div className="flex items-start gap-2 rounded-xl border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <Warning weight="fill" className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {mate.name}&apos;s last turn {failure.outcome === "aborted" ? "was stopped" : "failed"}
              {failure.reason ? `: ${failure.reason}` : ""}. Send a message to continue.
            </span>
          </div>
        )}
        {/* A mate that is a character is at work on its own line above
            the prompt; the prompt's top line is then left to the note on
            Auto-mate. */}
        {onStatusLine && (
          <ClipMateStatus name={mate.name} shape={mate.shape} avatar={avatar} busy={isBusy}>
            {statusWords}
          </ClipMateStatus>
        )}
        <RequestProgress mateId={mate._id} />
        <ChatApprovals mateId={mate._id} organizationId={mate.organizationId} />
        {/* The one message box (Kokonut UI's AI Composer): "@" offers who
            can be mentioned, "#" the channels this mate is in, the model
            selector sits in its bar. Images only, as before. */}
        <div id="tour-mate-composer">
          <AIComposer
            // The line on top is live while the mate works: what it is
            // doing now, for how long, and the way to stop it. At rest it
            // is the note on what Auto-mate is, and a way onto it.
            header={
              calling ? (
                <>
                  <CallLines voice={voice} />
                  {working}
                </>
              ) : voice.problem ? (
                <div className="flex min-h-9 items-center px-3 py-2 text-xs text-destructive">{voice.problem}</div>
              ) : working ? (
                working
              ) : autoModel ? (
                <ComposerNote
                  icon={autoModel.icon}
                  text={`${autoModel.name} picks the best model for each message`}
                  action="Use it"
                  inUse={model === autoModel.id}
                  onAction={() => void chooseModel(autoModel.name)}
                />
              ) : undefined
            }
            headerKey={calling ? "call" : voice.problem ? "problem" : working ? "working" : "note"}
            beforeSend={<VoiceButton voice={voice} />}
            mentions={mentionTriggers(channels, members)}
            accept="image/*"
            modelSelector={
              !calling && // the call's controls take its place
              models.length > 0 && (
                <AIModelSelector
                  models={models}
                  value={picked ?? { model, effort: thinkingLevel }}
                  onChange={(next) => void chooseSelection(next)}
                />
              )
            }
            onFill={filling}
            label={`Message ${mate.name}`}
            placeholder={`Message ${mate.name}`}
            onSubmit={async ({ text, files }) => {
              const images = await Promise.all(
                files
                  .filter((file) => file.type.startsWith("image/"))
                  .map(
                    (file) =>
                      new Promise<{ type: "image"; data: string; mimeType: string; filename: string }>((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () =>
                          resolve({ type: "image", data: String(reader.result).split(",")[1], mimeType: file.type, filename: file.name });
                        reader.onerror = reject;
                        reader.readAsDataURL(file);
                      }),
                  ),
              );
              if (text.trim()) voice.typed(text.trim());
              // Not waited for: a message sent mid-run joins the run at its
              // next step (Flue delivers to a busy conversation at the turn
              // boundary), so the box must not hold the next one back.
              void sendMessage(text.trim() || "See the attached image(s).", images.length ? { images } : undefined);
            }}
          />
        </div>
      </div>
    </div>
  );
}

// What the message box can name: "@" who can be mentioned, "#" the
// channels this mate is in, so "post this in #planning" names one it can
// post to (post_in_channel), on the same muted pill as a person.
function mentionTriggers(channels: readonly ChannelRef[] | undefined, members: readonly Mentionable[]): ComposerTrigger[] {
  return [
    {
      char: "@",
      label: "Mention someone",
      tokens: members.map((m) => ({ id: m.id, text: m.name, face: <Face who={m} size={20} />, ...(m.about ? { about: m.about } : {}), ...(inkOf(m) ? { ink: inkOf(m) } : {}) })),
    },
    {
      char: "#",
      label: "Name a channel",
      tokens: (channels ?? []).map((c) => ({
        id: c.channelId,
        text: c.title,
        face: c.type === "public" ? <Globe className="size-4 text-casuro-dark/70" /> : <LockSimple className="size-4 text-casuro-dark/70" />,
        about: c.type === "public" ? "Public channel" : c.type === "private" ? "Private channel" : "Direct channel",
      })),
    },
  ];
}
