"use client";

import { useCallback, useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Brain, CaretDoubleRight, DotsThree } from "@phosphor-icons/react/ssr";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { APP_BUILDER_CHARACTER, AppBuilderChat } from "./app-builder-chat";
import { ConnectGitHubButton } from "./github-button";
import { useBuilderFace } from "./use-app";

// The app builder's chat: a panel down the right
// side, as tall as the window, that can be dragged wider or folded away,
// its width easing over 200ms while the chat inside keeps its own. Folded,
// the chat stays mounted, so a run in progress carries on.
//
// On a phone there is no room for both: the chat covers the page under the
// bar when the page's toggle says so.

export const APP_BUILDER_CHAT_DEFAULT_WIDTH = 400;
const MIN_WIDTH = 300;
const MAX_WIDTH = 640;
const REASONING_KEY = "casuro.apps.showReasoning";

/** The builder as the page names it: its face, small, beside its name. */
export function AppBuilderMark({ appId }: { appId: string }) {
  // The mate it works as, when the app's maker picked one.
  const mate = useBuilderFace(appId);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {mate ? (
        <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={18} />
      ) : (
        <MateAvatar name="Builder" shape={APP_BUILDER_CHARACTER} size={18} />
      )}
      <span className="truncate text-[13px] font-medium text-casuro-dark">{mate?.name ?? "Builder"}</span>
    </span>
  );
}

// Whether the chat shows the builder's thinking and tool calls. The person's
// own choice, kept in their browser: an app has no setting for it.
function useShowReasoning() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount: the server cannot know a browser's choice
    setShown(window.localStorage.getItem(REASONING_KEY) === "1");
  }, []);
  const toggle = () =>
    setShown((was) => {
      window.localStorage.setItem(REASONING_KEY, was ? "0" : "1");
      return !was;
    });
  return [shown, toggle] as const;
}

export function AppBuilderAside({
  appId,
  sessionId,
  disabled,
  open,
  width,
  onWidthChange,
  onClose,
  phoneShown,
  onWorkingChange,
}: {
  appId: string;
  sessionId: string | null;
  /** The app was deleted: the builder takes no messages. */
  disabled: boolean;
  open: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  /** On a phone: whether the chat, not the preview, is showing. */
  phoneShown: boolean;
  /** Told when the builder starts and stops working (AppBuilderChat). */
  onWorkingChange?: (working: boolean) => void;
}) {
  const phone = useIsMobile();
  const reduceMotion = useReducedMotion();
  const [showReasoning, toggleReasoning] = useShowReasoning();
  // While the edge is being dragged the width follows the pointer exactly.
  const [resizing, setResizing] = useState(false);
  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      setResizing(true);
      const onMove = (e: PointerEvent) => {
        onWidthChange(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - e.clientX)));
      };
      const onUp = () => {
        setResizing(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [onWidthChange],
  );

  const chat = sessionId ? (
    <AppBuilderChat
      appId={appId}
      sessionId={sessionId}
      disabled={disabled}
      showReasoning={showReasoning}
      onWorkingChange={onWorkingChange}
    />
  ) : (
    <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
      Setting up the builder…
    </div>
  );

  if (phone) {
    return (
      <aside
        aria-label="Builder chat"
        className={cn("absolute inset-x-0 top-12 bottom-0 z-20 flex-col bg-background", phoneShown ? "flex" : "hidden")}
      >
        {chat}
      </aside>
    );
  }

  return (
    <motion.aside
      aria-label="Builder chat"
      aria-hidden={!open}
      // Folded, nothing inside can be tabbed to or clicked.
      inert={!open}
      initial={false}
      animate={{ width: open ? width : 0 }}
      transition={resizing || reduceMotion ? { duration: 0 } : { duration: 0.2, ease: "linear" }}
      className="relative h-full shrink-0 overflow-hidden print:hidden"
    >
      <div className="flex h-full flex-col border-l bg-background" style={{ width }}>
        <div
          onPointerDown={onPointerDown}
          className="absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize hover:bg-border/70 active:bg-border"
          title="Drag to resize"
        />
        <header className="flex h-12 shrink-0 items-center gap-1.5 pr-3.5 pl-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="Hide the builder chat"
            title="Hide the builder chat"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-casuro-dark/60 transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
          >
            <CaretDoubleRight className="size-3.5" />
          </button>
          <AppBuilderMark appId={appId} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Builder options"
                title="Builder options"
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-casuro-dark/60 outline-hidden transition-colors hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/15 data-[state=open]:bg-casuro-muted data-[state=open]:text-casuro-dark"
              >
                <DotsThree weight="bold" className="size-5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={6} className="w-52 min-w-0 rounded-xl p-1">
              {/* The switch flips in place: the menu stays open to show it. */}
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  toggleReasoning();
                }}
                className="h-7 cursor-pointer gap-2 rounded-md px-2 text-[13px] text-casuro-dark"
              >
                <Brain weight="light" className="size-4 text-casuro-dark" />
                <span className="flex-1">Show reasoning</span>
                <Switch checked={showReasoning} tabIndex={-1} aria-hidden className="pointer-events-none scale-75" />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* The app's code in the owner's GitHub: the builder, as a mate, is who works with it. */}
          <ConnectGitHubButton appId={appId} className="ml-auto" />
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">{chat}</div>
      </div>
    </motion.aside>
  );
}
