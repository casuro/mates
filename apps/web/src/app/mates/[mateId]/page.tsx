"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { DotsThree } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ProtectedPage } from "@/components/access-guard";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { NotificationBell } from "@/components/ui/notification-bell";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AllowMate } from "@/components/mates/allow-mate";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { MateChatPanel } from "@/components/mates/mate-chat-panel";
import { MateDialog } from "@/components/mates/mate-dialog";
import { MateWorkspace } from "@/components/mates/mate-workspace";
import { ShareMate } from "@/components/mates/share-mate";
import { workspaceTab } from "@/components/mates/workspace-tabs";
import { useAccount } from "@/components/account-provider";

// A mate's page. On a desktop: the conversation on the left, its screen
// (the owner's desktop, live) with its routines beneath on the right. On a
// phone there is no room to sit them side by side, so they stack - screen
// on top, chat filling the rest - the way watching something happen above
// a conversation reads naturally on a small display. Either way the screen
// folds away, which on a phone is what gives the chat the whole height.
// Routines stay beneath the screen on a desktop and are not surfaced on a
// phone, where the header belongs to what acts on this mate right now.

// The screen panel's curve: quick to start, long to settle, so it glides
// in rather than lands.
const PANEL_EASE = [0.32, 0.72, 0, 1] as const;

/**
 * Whether the page is laid out side by side (md and up), and how wide the
 * screen panel is there: 46% of the page, never under 400px or over 760px,
 * as the layout always had it. Measured in pixels because the slide
 * animates a width, and a percentage floored by a minimum cannot be one.
 */
function usePanelLayout(ref: RefObject<HTMLDivElement | null>) {
  const [layout, setLayout] = useState(() => ({
    desktop: typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches,
    panelWidth: 520,
  }));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const query = window.matchMedia("(min-width: 768px)");
    const measure = () =>
      setLayout({
        desktop: query.matches,
        panelWidth: Math.round(Math.min(760, Math.max(400, el.clientWidth * 0.46))),
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    query.addEventListener("change", measure);
    return () => {
      observer.disconnect();
      query.removeEventListener("change", measure);
    };
  }, [ref]);
  return layout;
}

/**
 * The model this mate runs on, changeable from the header: the same list
 * the settings dialog offers (Auto-mate first, then what the organization
 * allows), saved as soon as one is picked.
 */
/** How often an open, visible mate page tells Convex the owner is here. */
const PRESENCE_EVERY_MS = 2 * 60_000;

// The owner is with the mate while its page is open and in view: when the
// page comes up, when it is brought back to the front, and every couple of
// minutes while it stays there. The mate goes by this when a call comes in
// (convex/mates/phone.ts callReport): here, the chat reaches them; away, it
// rings them.
function useOwnerPresence(mateId: Id<"mates">) {
  const markSeen = useMutation(api.mates.index.markOwnerSeen);
  // Hidden or closed, the chat is no longer in view, and a reply is worth
  // a push to the owner's phone (convex/mates/push.ts).
  const markLeft = useMutation(api.mates.index.markOwnerLeft);
  useEffect(() => {
    const left = () => void markLeft({ mateId }).catch(() => undefined);
    const seen = () => {
      if (document.visibilityState === "visible") void markSeen({ mateId }).catch(() => undefined);
    };
    const changed = () => (document.visibilityState === "visible" ? seen() : left());
    seen();
    const timer = window.setInterval(seen, PRESENCE_EVERY_MS);
    document.addEventListener("visibilitychange", changed);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", changed);
      left();
    };
  }, [mateId, markSeen, markLeft]);
}

function MatePage() {
  const params = useParams<{ mateId: string }>();
  const router = useRouter();
  const mateId = params.mateId as Id<"mates">;
  const { accountId } = useAccount();
  const mate = useQuery(api.mates.index.get, { mateId });
  useOwnerPresence(mateId);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The workspace is hidden until asked for: the conversation has the page
  // to itself. The address says whether it is open and on which tab
  // (workspace-tabs.ts): the sidebar's Workspace rows open and close it,
  // and a notification's link opens it the same way.
  const tab = workspaceTab(useSearchParams().get("tab"));
  const layoutRef = useRef<HTMLDivElement>(null);
  const { desktop, panelWidth } = usePanelLayout(layoutRef);
  const reduceMotion = useReducedMotion();
  const [busy, setBusy] = useState(false);

  // A mate that is gone (deleted, or never this owner's) sends the page
  // back to the list. Navigation is a state change on the router, so it
  // runs after render rather than during it, which React flags.
  useEffect(() => {
    if (mate === null || (mate && accountId && mate.organizationId !== accountId)) router.replace("/");
  }, [accountId, mate, router]);

  if (mate === null || (mate && accountId && mate.organizationId !== accountId)) return null;

  return (
    // Dynamic viewport height: a phone's address bar slides away, and
    // 100vh would leave the composer under it.
    <div className="flex h-[100dvh] flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 pr-2 sm:pr-4">
        <div className="flex min-w-0 items-center gap-2 px-2 sm:px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator
            orientation="vertical"
            className="mr-2 hidden data-[orientation=vertical]:h-4 sm:block"
          />
          {/* Mates > [name], the same crumb the assessment pages wear. The section crumb is the way back; the leaf keeps being
              the mate itself, which opens its settings when tapped. On a
              phone only the leaf shows, as elsewhere. */}
          <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap">
              <BreadcrumbItem className="hidden md:block">
                <BreadcrumbLink asChild>
                  <Link href="/">Home</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="hidden md:block" />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="min-w-0">
                  {mate ? (
                    // Who the mate is doubles as the way to change it: tapping
                    // the mascot or the name opens its settings, which is where
                    // a person looks for them anyway.
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true)}
                      title={`${mate.name}'s settings`}
                      className="-mx-1.5 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-casuro-muted"
                    >
                      <MateAvatar
                        name={mate.name} shape={mate.shape} avatar={avatarOf(mate)}
                        size={20}
                        // A portrait here, at its laptop while busy.
                        working={busy}
                      />
                      <span className="truncate text-sm font-normal text-casuro-dark">{mate.name}</span>
                    </button>
                  ) : (
                    <Skeleton className="h-5 w-32" />
                  )}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          {/* The mate's name opens its settings too; the dots are the
              control that looks like it does. */}
          {mate && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label={`${mate.name}'s settings`}
                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-casuro-dark/60 transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
                >
                  <DotsThree weight="bold" className="size-5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Settings</TooltipContent>
            </Tooltip>
          )}
        </div>
        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          {mate && <ShareMate key={mate._id} mateId={mate._id} name={mate.name} />}
          <NotificationBell />
        </div>
      </header>

      {/* Stacked on a phone with the screen first, side by side from md up
          where the chat comes first. */}
      <div ref={layoutRef} className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* The screen slides rather than snaps: sideways on a desktop,
            where the chat widens into the room it leaves, and down on a
            phone, where it sits above the chat. Its contents keep their
            full width while it moves, so the edge reveals them instead of
            squeezing them. Closed, it unmounts, and the live screen stops. */}
        <AnimatePresence initial={false}>
          {tab && (
            <motion.aside
              key="screen"
              initial={desktop ? { width: 0, opacity: 0 } : { height: 0, opacity: 0 }}
              animate={desktop ? { width: panelWidth, opacity: 1 } : { height: "auto", opacity: 1 }}
              exit={desktop ? { width: 0, opacity: 0 } : { height: 0, opacity: 0 }}
              transition={
                reduceMotion
                  ? { duration: 0 }
                  : { duration: 0.45, ease: PANEL_EASE, opacity: { duration: 0.3, ease: PANEL_EASE } }
              }
              className="order-1 shrink-0 overflow-hidden border-b md:order-2 md:border-b-0"
            >
              <div
                className="flex flex-col px-3 pt-1 sm:px-6 md:h-full"
                style={desktop ? { width: panelWidth } : undefined}
              >
                {mate ? (
                  <MateWorkspace mate={mate} busy={busy} tab={tab} />
                ) : (
                  <Skeleton className="aspect-16/10 w-full rounded-xl" />
                )}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        <section
          className="order-2 flex min-h-0 min-w-0 flex-1 flex-col md:order-1"
        >
          {mate?.locked && <AllowMate mateId={mate._id} name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} />}
          {mate ? (
            // Keyed by mate: moving from one mate to another keeps this page
            // mounted, and each conversation should open fresh, greeting
            // included.
            <MateChatPanel key={mate._id} mate={mate} onBusyChange={setBusy} />
          ) : (
            <div className="flex-1 space-y-4 p-6">
              <Skeleton className="ml-auto h-9 w-2/5 rounded-2xl" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          )}
        </section>
      </div>

      {mate && (
        <>
          <MateDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            organizationId={mate.organizationId}
            mate={mate}
          />
        </>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <ProtectedPage>
      <MatePage />
    </ProtectedPage>
  );
}
