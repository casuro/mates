"use client";

import { AnimatePresence } from "motion/react";
import {
  ComposerAddAttachment,
  ComposerAttachments,
  UserMessageAttachments,
} from "@/components/assistant-ui/elements/attachment.aui";
import { File } from "@/components/assistant-ui/elements/file";
import { ThreadFollowupSuggestions } from "@/components/assistant-ui/elements/follow-up-suggestions.aui";
import { Image } from "@/components/assistant-ui/elements/image";
import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "@/components/assistant-ui/elements/reasoning.aui";
import { ToolFallback } from "@/components/assistant-ui/elements/tool-fallback.aui";
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from "@/components/assistant-ui/elements/tool-group.aui";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePartPrimitive,
  MessagePrimitive,
  SuggestionPrimitive,
  ThreadPrimitive,
  type FileMessagePartComponent,
  type ImageMessagePartComponent,
  type TextMessagePartComponent,
  type ToolCallMessagePartComponent,
  unstable_useThreadMessageIds,
  useAuiState,
} from "@assistant-ui/react";
import { CaretDown } from "@phosphor-icons/react/ssr";
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MicIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  type ComponentType,
  type FC,
  type PropsWithChildren,
} from "react";

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; the remaining slots override how the
 * assistant message renders tool calls and part groups. Tool UIs registered
 * by name (toolkit `render`, `useAssistantDataUI`) take precedence over
 * `ToolFallback`.
 */
export type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  ReasoningGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  /**
   * Show only what the agent says: its reasoning and tool calls are left
   * out, for a chat that reads as answers rather than working.
   */
  hideWork?: boolean | undefined;
  /**
   * Drawn beneath the message for as long as the agent runs, in place of
   * the "working" dot, for a chat that shows who is working rather than a
   * dot (a mate's mascot). Mounted under AnimatePresence, so it can use
   * usePresence to play an exit.
   */
  Working?: ComponentType | undefined;
  /**
   * The ChatGPT-style rows under messages: Copy and Edit under the
   * owner's (on hover), Copy and Try again under the latest reply. Off,
   * the thread keeps its compact look: Edit beside the owner's message and
   * no row under replies.
   */
  messageActions?: boolean | undefined;
  /**
   * Who sent a person's message, drawn on a line above it, for a host whose
   * thread several people write in (the app builder). With it the
   * message is not a bubble on the right: it sits on the left under its
   * sender, the way a reply sits under its agent, so everyone in the
   * thread reads down one side.
   */
  UserHeader?: ComponentType | undefined;
  /**
   * How the text of the owner's messages is drawn, for a host whose
   * messages carry references to show as more than words (a mate chat's
   * #channel names). Plain text by default.
   */
  UserText?: TextMessagePartComponent | undefined;
  /**
   * How a reply's text is drawn, in place of the plain markdown, for a host
   * whose replies name things it can show as more than words (a mate chat's
   * #channels and @mates). Rendered in the message part's context, so it
   * can be a MarkdownText with extra plugins.
   */
  AssistantText?: ComponentType | undefined;
  /**
   * Drawn above each message's content, for a host that says something
   * about some of them (a mate chat's "On <Mac>"). It reads the message it
   * is in, and draws nothing for the rest.
   */
  Above?: ComponentType | undefined;
  /**
   * Drawn above the first message, for a host that reads its history a
   * page at a time: what loads the older messages when scrolled to.
   */
  Earlier?: ComponentType | undefined;
};

export type ThreadProps = {
  components?: ThreadComponents | undefined;
  autoFocus?: boolean | undefined;
  /**
   * How wide the messages may run, as a CSS length. The whole host by
   * default, for surfaces whose card already bounds the line length; a
   * full-page chat caps it so lines stay readable on a wide screen.
   */
  maxWidth?: string | undefined;
};

const EMPTY_COMPONENTS: ThreadComponents = {};

/**
 * Opt-in action on user messages: hosts whose thread drives a versioned
 * artifact (the simulation builder) provide a handler, and every user bubble
 * with a restorable state gets a "Restore to this message" button.
 */
export type UserMessageRestore = {
  canRestore: (messageId: string) => boolean;
  onRestore: (messageId: string) => void;
};

export const UserMessageRestoreContext =
  createContext<UserMessageRestore | null>(null);

const ThreadComponentsContext =
  createContext<ThreadComponents>(EMPTY_COMPONENTS);

// Startup exposes a loading placeholder thread; treat it as a new chat so
// the composer mounts centered. Loads after startup keep the docked layout.
const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

// A switched thread that is still fetching its history: skeleton, not welcome.
const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

export const ThreadHistorySkeleton: FC = () => (
  <div
    data-slot="aui_thread-history-skeleton"
    role="status"
    className="animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]"
  >
    <span className="sr-only">Loading conversation</span>
    <Skeleton className="ml-auto h-9 w-2/5 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
    </div>
    <Skeleton className="ml-auto h-9 w-1/3 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-10/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
    </div>
  </div>
);

export const Thread: FC<ThreadProps> = ({
  components = EMPTY_COMPONENTS,
  autoFocus = true,
  maxWidth = "100%",
}) => {
  const isEmpty = useAuiState(isNewChatView);

  return (
    <ThreadComponentsContext.Provider value={components}>
      <ThreadRoot isEmpty={isEmpty} autoFocus={autoFocus} maxWidth={maxWidth} />
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<{ isEmpty: boolean; autoFocus: boolean; maxWidth: string }> = ({
  isEmpty,
  autoFocus,
  maxWidth,
}) => {
  const { Welcome = ThreadWelcome, Earlier, messageActions } = useContext(ThreadComponentsContext);

  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
      style={{
        // Casuro: fill the host by default (the Evaluation tab's card
        // already bounds the line length); see ThreadProps.maxWidth.
        ["--thread-max-width" as string]: maxWidth,
        ["--composer-bg" as string]: "var(--color-card)",
        ["--composer-radius" as string]: "1.5rem",
        ["--composer-padding" as string]: "8px",
      }}
    >
      <ThreadPrimitive.Viewport
        turnAnchor="top"
        data-slot="aui_thread-viewport"
        className="relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth"
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4",
            isEmpty && "justify-center",
          )}
        >
          <AuiIf condition={isNewChatView}>
            <Welcome />
          </AuiIf>
          <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton />
          </AuiIf>

          {Earlier && <Earlier />}

          <div
            data-slot="aui_message-group"
            // Room between turns for the action row that floats below a
            // message on hover, so it never crowds the next one.
            className={cn("mb-14 flex flex-col empty:hidden", messageActions ? "gap-y-10" : "gap-y-6")}
          >
            <ThreadMessages />
          </div>

          <ThreadPrimitive.ViewportFooter
            className={cn(
              "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-4 md:pb-6",
              !isEmpty &&
                "sticky bottom-0 mt-auto rounded-t-(--composer-radius)",
            )}
          >
            <ThreadScrollToBottom />
            <ThreadFollowupSuggestions />
            <Composer autoFocus={autoFocus} />
            <AuiIf condition={(s) => isNewChatView(s) && s.composer.isEmpty}>
              <ThreadSuggestions />
            </AuiIf>
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

// Casuro: messages keyed by id rather than by place. Keyed by place, a page
// of older messages put in front (agent-thread/earlier-messages.tsx) drew
// every message into the element of another, and the browser's scroll
// anchoring held on to an element whose message had changed.
const MESSAGE_COMPONENTS = { Message: ThreadMessage } as const;

const ThreadMessages: FC = () => {
  const ids = unstable_useThreadMessageIds();
  return ids.map((id) => (
    <ThreadPrimitive.Unstable_MessageById key={id} messageId={id} components={MESSAGE_COMPONENTS} />
  ));
};

function ThreadMessage() {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } =
    useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);

  if (isEditing) return <EditComposer />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
}

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      {/* Casuro: plain button + phosphor icon — the registry version's
          lucide arrow did not render inside TooltipIconButton here. */}
      {/* Casuro: it appears only once it has been wanted for 0.7s. As a
          reply streams, each new line leaves the viewport short of the
          bottom for a frame, until the top anchor's reserve catches up,
          and the arrow flashed at every one; it also showed for the
          half second a sent message takes to scroll to the top. Going is
          immediate. */}
      <button
        type="button"
        aria-label="Scroll to bottom"
        className="aui-thread-scroll-to-bottom border-border bg-background hover:bg-accent absolute -top-12 z-10 flex h-9 w-9 items-center justify-center self-center rounded-full border shadow-sm transition-[visibility] delay-700 duration-0 disabled:invisible disabled:delay-0"
      >
        <CaretDown weight="bold" className="h-4 w-4 text-casuro-dark" />
      </button>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col items-center px-4 text-center">
      <h1 className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-medium tracking-tight duration-200">
        How can I help you today?
      </h1>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-wrap items-center justify-center gap-2 px-4">
      <ThreadPrimitive.Suggestions>
        {() => <ThreadSuggestionItem />}
      </ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send asChild>
        <Button
          variant="ghost"
          className="aui-thread-welcome-suggestion text-foreground hover:bg-muted border-border/60 h-auto gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-normal whitespace-nowrap transition-colors"
        >
          <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1" />
          <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 empty:hidden" />
        </Button>
      </SuggestionPrimitive.Trigger>
    </div>
  );
};

const Composer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => {
  return (
    <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
      <ComposerPrimitive.AttachmentDropzone asChild>
        <div
          data-slot="aui_composer-shell"
          className="border-border/60 data-[dragging=true]:border-ring focus-within:border-border dark:border-muted-foreground/15 dark:focus-within:border-muted-foreground/30 flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border bg-(--composer-bg) p-(--composer-padding) transition-[border-color] data-[dragging=true]:border-dashed data-[dragging=true]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]"
        >
          <ComposerAttachments />
          <ComposerPrimitive.Input
            placeholder="Send a message..."
            className="aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-1 text-base leading-6 outline-none"
            rows={1}
            autoFocus={autoFocus}
            enterKeyHint="send"
            aria-label="Message input"
          />
          <ComposerAction />
        </div>
      </ComposerPrimitive.AttachmentDropzone>
    </ComposerPrimitive.Root>
  );
};

const ComposerAction: FC = () => {
  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-between">
      <ComposerAddAttachment />
      <div className="flex items-center gap-1.5">
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <AuiIf condition={(s) => s.composer.dictation == null}>
            <ComposerPrimitive.Dictate asChild>
              <TooltipIconButton
                tooltip="Voice input"
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-dictate text-muted-foreground hover:text-foreground size-7 rounded-full"
                aria-label="Start voice input"
              >
                <MicIcon className="aui-composer-dictate-icon size-4" />
              </TooltipIconButton>
            </ComposerPrimitive.Dictate>
          </AuiIf>
          <AuiIf condition={(s) => s.composer.dictation != null}>
            <ComposerPrimitive.StopDictation asChild>
              <TooltipIconButton
                tooltip="Stop dictation"
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-stop-dictation text-destructive size-7 rounded-full"
                aria-label="Stop voice input"
              >
                <SquareIcon className="aui-composer-stop-dictation-icon size-3.5 animate-pulse fill-current" />
              </TooltipIconButton>
            </ComposerPrimitive.StopDictation>
          </AuiIf>
        </AuiIf>
        <AuiIf condition={(s) => !s.thread.isRunning}>
          <ComposerPrimitive.Send asChild>
            <TooltipIconButton
              tooltip="Send message"
              side="bottom"
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-send size-7 rounded-full"
              aria-label="Send message"
            >
              <ArrowUpIcon className="aui-composer-send-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf condition={(s) => s.thread.isRunning}>
          <ComposerPrimitive.Cancel asChild>
            <Button
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-cancel size-7 rounded-full"
              aria-label="Stop generating"
            >
              <SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" />
            </Button>
          </ComposerPrimitive.Cancel>
        </AuiIf>
      </div>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

/**
 * The agent at work, beneath its message for as long as the message runs.
 * Not the parts' indicator slot: that one goes the moment any text exists
 * (even an empty part about to stream, which read as the agent vanishing
 * before its answer), and it unmounts at once, with no way to leave. Here
 * AnimatePresence keeps it mounted while it plays its own exit.
 */
const WorkingSlot: FC<{ Working: ComponentType }> = ({ Working }) => {
  const running = useAuiState((s) => s.message.status?.type === "running");
  return <AnimatePresence>{running && <Working key="working" />}</AnimatePresence>;
};

const AssistantMessage: FC = () => {
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    ReasoningGroup,
    hideWork,
    Working,
    messageActions,
    AssistantText: ReplyText = MarkdownText,
    Above,
  } = useContext(ThreadComponentsContext);

  const ACTION_BAR_PT = "pt-1.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className={cn(
        "fade-in slide-in-from-bottom-1 animate-in relative duration-150",
        // content-visibility clips paint to the message's box, which would
        // cut off an action row floating below it.
        !messageActions && "[contain-intrinsic-size:auto_200px] [content-visibility:auto]",
      )}
    >
      {/* Casuro: pl-10 indents each agent's content under its badge; the
          badge itself pulls back with -ml-10 so avatars stay on the rail. */}
      <div
        data-slot="aui_assistant-message-content"
        // With the working hidden there is no avatar to leave a rail for.
        className={cn(
          "text-foreground px-2 leading-relaxed wrap-break-word",
          !hideWork && "pl-12",
        )}
      >
        {Above && <Above />}
        <MessagePrimitive.GroupedParts
          // A Working component is drawn by WorkingSlot below instead, so
          // it can stay for the whole turn and animate out when it ends.
          indicator={Working ? "never" : undefined}
          groupBy={groupPartByType({
            reasoning: ["group-chainOfThought", "group-reasoning"],
            "tool-call": ["group-chainOfThought", "group-tool"],
            "standalone-tool-call": [],
          })}
        >
          {({ part, children }) => {
            if (
              hideWork &&
              (part.type === "group-tool" ||
                part.type === "group-reasoning" ||
                part.type === "reasoning" ||
                part.type === "tool-call")
            ) {
              return null;
            }
            switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-tool":
                if (ToolGroup) {
                  return <ToolGroup group={part}>{children}</ToolGroup>;
                }
                return (
                  <ToolGroupRoot variant="ghost">
                    <ToolGroupTrigger
                      count={part.indices.length}
                      active={part.status.type === "running"}
                    />
                    <ToolGroupContent>{children}</ToolGroupContent>
                  </ToolGroupRoot>
                );
              case "group-reasoning": {
                if (ReasoningGroup) {
                  return (
                    <ReasoningGroup group={part}>{children}</ReasoningGroup>
                  );
                }
                const running = part.status.type === "running";
                return (
                  <ReasoningRoot streaming={running}>
                    <ReasoningTrigger active={running} />
                    <ReasoningContent aria-busy={running}>
                      <ReasoningText>{children}</ReasoningText>
                    </ReasoningContent>
                  </ReasoningRoot>
                );
              }
              case "text":
                // With the working hidden the host passes only a reply's
                // answer (mates: answersOnly). Its streaming text drops the
                // trailing dot (globals.css), since the host's Working
                // component shows the agent at work instead.
                return hideWork ? (
                  <div data-slot="aui_answer-part">
                    <ReplyText />
                  </div>
                ) : (
                  <ReplyText />
                );
              case "reasoning":
                return <Reasoning {...part} />;
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "file":
                return (
                  <div data-slot="aui_assistant-message-file" className="py-1">
                    <File {...part} />
                  </div>
                );
              case "image":
                return (
                  <div data-slot="aui_assistant-message-image" className="py-1">
                    {/* eslint-disable-next-line jsx-a11y/alt-text -- a message-part component, not <img>; it sets alt itself (./image.tsx) */}
                    <Image {...part} />
                  </div>
                );
              case "indicator":
                if (Working) return <Working />;
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    className="animate-pulse font-sans"
                    aria-label="Assistant is working"
                  >
                    {"●"}
                  </span>
                );
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        {Working && <WorkingSlot Working={Working} />}
        <MessageError />
      </div>

      {messageActions ? (
        // On hover, floating over the gap below so nothing shifts when it
        // appears. Inside the message, so the pointer can travel down onto
        // it without the hover ending.
        <div className={cn("absolute top-full left-0 z-10 px-2", !hideWork && "pl-12")}>
          <ReplyActionBar />
        </div>
      ) : (
        // Casuro: action bar + branch picker hidden — the Evaluation tab
        // renders many per-agent messages and the reserved footer space
        // created large gaps between them.
        <div
          data-slot="aui_assistant-message-footer"
          className={cn("ms-2 hidden items-center", ACTION_BAR_HEIGHT)}
        >
          <BranchPicker />
          <AssistantActionBar />
        </div>
      )}
    </MessagePrimitive.Root>
  );
};

/** assistant-ui's Copy, ticking once copied: shared by the message rows. */
const CopyButton: FC = () => (
  <ActionBarPrimitive.Copy asChild>
    <TooltipIconButton tooltip="Copy">
      <AuiIf condition={(s) => s.message.isCopied}>
        <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
      </AuiIf>
      <AuiIf condition={(s) => !s.message.isCopied}>
        <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
      </AuiIf>
    </TooltipIconButton>
  </ActionBarPrimitive.Copy>
);

/**
 * A message its host marked (`metadata.custom.fixed`) as not the
 * conversation's own: it can be copied, not edited or tried again.
 */
const isFixed = (message: { metadata: { custom: Record<string, unknown> } }) => message.metadata.custom.fixed === true;

/**
 * The row under a reply, on hover: Copy, and Try again on the latest one
 * only. A reply arrives as several messages (one per step), and a step
 * with no text to copy gets no row.
 */
const ReplyActionBar: FC = () => (
  <AuiIf condition={(s) => s.message.content.some((p) => p.type === "text" && p.text.trim() !== "")}>
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-reply-action-bar-root text-muted-foreground -ms-1.5 flex gap-0.5 pt-1"
    >
      <CopyButton />
      <AuiIf condition={(s) => s.message.isLast && !isFixed(s.message)}>
        <ActionBarPrimitive.Reload asChild>
          <TooltipIconButton tooltip="Try again">
            <RefreshCwIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.Reload>
      </AuiIf>
    </ActionBarPrimitive.Root>
  </AuiIf>
);

const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <CopyButton />
      <ActionBarPrimitive.Reload asChild>
        <TooltipIconButton tooltip="Refresh">
          <RefreshCwIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Reload>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger asChild>
          <TooltipIconButton
            tooltip="More"
            className="data-[state=open]:bg-accent"
          >
            <MoreHorizontalIcon />
          </TooltipIconButton>
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5"
        >
          <ActionBarPrimitive.ExportMarkdown asChild>
            <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none">
              <DownloadIcon className="size-4" />
              Export as Markdown
            </ActionBarMorePrimitive.Item>
          </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const UserFilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-file" className="py-1">
    <File {...part} />
  </div>
);

const UserImagePart: ImageMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-image" className="py-1">
    {/* eslint-disable-next-line jsx-a11y/alt-text -- a message-part component, not <img>; it sets alt itself (./image.tsx) */}
    <Image {...part} />
  </div>
);

// The library's own text part keeps runs of spaces since 0.16; a sent message
// folds them and keeps only its line breaks.
const UserTextPart: TextMessagePartComponent = () => (
  <p className="whitespace-pre-line">
    <MessagePartPrimitive.Text />
  </p>
);

const UserMessage: FC = () => {
  const { messageActions, UserText, UserHeader, Above } = useContext(ThreadComponentsContext);
  if (UserHeader) {
    return (
      <MessagePrimitive.Root
        data-slot="aui_user-message-root"
        className="fade-in slide-in-from-bottom-1 animate-in relative px-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
        data-role="user"
      >
        <UserHeader />
        {/* Under the sender's name, past their picture (32px and a 10px
            gap), so the picture runs down beside the first line. */}
        <div className="aui-user-message-line peer pl-[42px] wrap-break-word empty:hidden">
          <UserMessageAttachments />
          <MessagePrimitive.Parts
            components={{ File: UserFilePart, Image: UserImagePart, Text: UserText ?? UserTextPart }}
          />
        </div>
        <div className="absolute top-0 right-1 peer-empty:hidden">
          <UserActionBar />
        </div>
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root
      data-slot="aui_user-message-root"
      className={cn(
        "fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [&:where(>*)]:col-start-2",
        // As for replies: content-visibility would clip the floating row.
        !messageActions && "[contain-intrinsic-size:auto_200px] [content-visibility:auto]",
      )}
      data-role="user"
    >
      {Above && <Above />}
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-xl px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Parts
            components={{ File: UserFilePart, Image: UserImagePart, Text: UserText ?? UserTextPart }}
          />
        </div>
        {messageActions ? (
          // Beneath the bubble on hover, the way ChatGPT keeps them, but
          // floating over the gap so the messages below never shift.
          <div className="absolute top-full right-0 z-10 pt-1">
            <UserMessageActionRow />
          </div>
        ) : (
          <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
            <UserActionBar />
          </div>
        )}
      </div>


      <BranchPicker
        data-slot="aui_user-branch-picker"
        className="col-span-full col-start-1 row-start-3 -me-1 justify-end"
      />
    </MessagePrimitive.Root>
  );
};

const UserMessageActionRow: FC = () => (
  <ActionBarPrimitive.Root
    hideWhenRunning
    autohide="always"
    className="aui-user-action-row-root text-muted-foreground flex gap-0.5"
  >
    <CopyButton />
    <AuiIf condition={(s) => !isFixed(s.message)}>
      <ActionBarPrimitive.Edit asChild>
        <TooltipIconButton tooltip="Edit">
          <PencilIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Edit>
    </AuiIf>
  </ActionBarPrimitive.Root>
);

const UserActionBar: FC = () => {
  const restore = useContext(UserMessageRestoreContext);
  const messageId = useAuiState((s) => s.message.id);
  const restorable = restore?.canRestore(messageId) ?? false;
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      {restore ? (
        restorable && (
          <TooltipIconButton
            tooltip="Restore to this checkpoint"
            className="aui-user-action-restore"
            onClick={() => restore.onRestore(messageId)}
          >
            <RotateCcwIcon />
          </TooltipIconButton>
        )
      ) : (
        <ActionBarPrimitive.Edit asChild>
          <TooltipIconButton tooltip="Edit" className="aui-user-action-edit">
            <PencilIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.Edit>
      )}
    </ActionBarPrimitive.Root>
  );
};

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-border/60 dark:border-muted-foreground/15 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-(--composer-radius) border bg-(--composer-bg)">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 rounded-full px-3.5"
            >
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 rounded-full px-3.5">
              Update
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip="Previous">
          <ChevronLeftIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip="Next">
          <ChevronRightIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
