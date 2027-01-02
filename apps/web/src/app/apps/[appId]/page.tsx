"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  CircleNotch,
  DeviceMobile,
  GearSix,
  Globe,
  Monitor,
  X,
} from "@phosphor-icons/react/ssr";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import {
  APP_BUILDER_CHAT_DEFAULT_WIDTH,
  AppBuilderAside,
  AppBuilderMark,
} from "@/components/apps/app-builder-aside";
import { AppBar } from "@/components/apps/app-header";
import { APP_BUILDER_CHARACTER } from "@/components/apps/app-builder-chat";
import { ClipMascot } from "@/components/mates/clip-mascot";
import { AppBackSide, asAppPanel, asPublishTab, type AppPanelKey, type PublishTab } from "@/components/apps/app-panels";
import { AppSetupNotice } from "@/components/apps/app-setup-notice";
import { barPath,
  appAddress,
  appsDomain,
  canPublish,
  BUILDING_FRAME,
  previewAddress,
  previewStage,
} from "@/components/apps/logic";
import type { OpenWebhooks } from "@/components/apps/panels/webhooks";
import type { AppRecord, AppRelease, AppSession } from "@/components/apps/types";
import { useApp } from "@/components/apps/use-app";
import { usePreviewWake } from "@/components/apps/use-preview-wake";
import { cn } from "@/lib/utils";
import { ThinkingOrb } from "thinking-orbs";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { PANEL } from "@/components/brand/corners";

// An app's builder: a bar, the work in a window on the left, and the builder's chat in a panel down the right side that
// folds away. The window is kept slight - back and forward, the preview's
// address, a few quiet controls, one hairline - so the app has the room.
// There are no steps to move between: the builder builds from the first
// message and the window shows the app; its data model and publishing are
// panels like the rest (?panel=publish, ?panel=settings), so reload and back
// land where the person was. On a phone the chat and the window take turns.

// The preview's address, drawn as one field like a browser's. Only the
// path can be typed: the app's own address is the start of the same line
// and is not part of the input, so it cannot be changed. Enter takes the
// preview to the path. A long path is shortened until it is clicked into.
function AddressField({ host, path, onGo }: { host: string; path: string; onGo: (path: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = draft ?? barPath(path);
  return (
    <form
      className="flex min-w-0 justify-center"
      onSubmit={(event) => {
        event.preventDefault();
        const typed = (draft ?? path).trim();
        // A path of this app only: one leading slash, never another host.
        onGo(`/${typed.replace(/^[/\\]+/, "")}`);
        setDraft(null);
        input.current?.blur();
      }}
    >
      {/* A label, so a click anywhere on the address lands in the path. */}
      <label
        title="Type a page of the app and press Enter"
        className="flex h-6 max-w-full min-w-0 cursor-text items-center rounded-md px-2 text-[12px] text-casuro-dark/45 transition-colors hover:bg-casuro-muted focus-within:bg-casuro-muted focus-within:text-casuro-dark"
      >
        <Globe className="mr-1.5 size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0">{host}</span>
        <input
          ref={input}
          name="path"
          aria-label="Page of the preview"
          value={shown}
          spellCheck={false}
          autoComplete="off"
          // As wide as what it holds, so host and path read as one address.
          style={{ width: `${Math.max(shown.length, 1) + 1}ch` }}
          onFocus={(event) => {
            setDraft(path || "/");
            const field = event.currentTarget;
            requestAnimationFrame(() => field.select());
          }}
          onBlur={() => setDraft(null)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.blur();
          }}
          className="min-w-0 shrink bg-transparent p-0 text-[12px] text-inherit outline-hidden [field-sizing:content]"
        />
      </label>
    </form>
  );
}

// A control in the window's bar: one small square, quiet until pointed at.
function BarButton({
  label,
  active,
  className,
  children,
  ...props
}: {
  label: string;
  active?: boolean;
  children: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn(
        "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-casuro-dark/55 transition-colors hover:bg-casuro-muted hover:text-casuro-dark disabled:pointer-events-none disabled:opacity-50",
        active && "bg-casuro-muted text-casuro-dark",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export default function AppBuilderPage() {
  const { appId } = useParams<{ appId: string }>();
  const data = useApp(appId) as
    | {
        app: AppRecord;
        session: AppSession | null;
        releases: AppRelease[];
        url: string | null;
        isPlaybook?: boolean;
        /** The webhook routes each space opens. */
        webhooks?: OpenWebhooks;
      }
    | null
    | undefined;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [frameKey, setFrameKey] = useState(0);
  const [phoneView, setPhoneView] = useState<"chat" | "preview">("chat");
  const [chatOpen, setChatOpen] = useState(true);
  // Whether the builder is working on a message: shown on the button that
  // brings the chat back, so a folded chat still says the app is building.
  const [builderWorking, setBuilderWorking] = useState(false);
  const [chatWidth, setChatWidth] = useState(APP_BUILDER_CHAT_DEFAULT_WIDTH);
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");

  // An app opens with the room it needs: the app sidebar folds to its icons
  // and the builder's chat is open on the right. Leaving the app puts the
  // sidebar back as it was.
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar();
  const sidebarWas = useRef(sidebarOpen);
  useEffect(() => {
    const was = sidebarWas.current;
    setSidebarOpen(false);
    return () => {
      if (was) setSidebarOpen(true);
    };
    // Once per app opened, not on every toggle while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sidebar's own state is read once, on arrival
  }, [appId]);

  const app = data?.app;
  const session = data?.session ?? null;
  const releases = data?.releases ?? [];
  const setPanel = (next: AppPanelKey | null, tab?: PublishTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === null) params.delete("panel");
    else params.set("panel", next);
    // Publish's own tab goes with it and with nothing else.
    if (next === "publish" && tab && tab !== "versions") params.set("tab", tab);
    else params.delete("tab");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };
  const panel = asAppPanel(searchParams.get("panel"));
  const publishTab = asPublishTab(searchParams.get("tab"), searchParams.get("panel"));
  // The tab last shown stays drawn while the canvas turns back to its front.
  const [lastPanel, setLastPanel] = useState<AppPanelKey>("settings");
  if (panel && panel !== lastPanel) setLastPanel(panel);
  const shownPanel = panel ?? lastPanel;
  const address = data?.url ?? (app ? appAddress(app.slug, appsDomain()) : null);
  // The preview is framed through the gateway, which signs managers in to it
  //; session.previewUrl is the sandbox's own address, which
  // takes no traffic but the gateway's. It is only a sign that one is running.
  const preview = session?.previewUrl && app ? previewAddress(app.slug, appsDomain()) : null;
  // The builder's sandbox stops a while after it was last used; the page
  // wakes it while the preview is on screen, so a returning owner finds it
  // serving without asking the builder for anything.
  const wake = usePreviewWake(
    session?._id ?? null,
    Boolean(session) && app?.status !== "deleted",
    session?.previewUrl ? session.updatedAt : null,
  );
  // Gone (deleted here, in another tab, or by someone else): back to Apps.
  const gone = data === null;
  useEffect(() => {
    if (gone) router.replace("/library");
  }, [gone, router]);

  // Until the app's own first page works, the sandbox serves the bare
  // starter (an example page whose database is not set up yet): never
  // shown. The window says the app is being built instead.
  const stage = previewStage(session, wake.phase);
  const building = stage === "building";
  const showsPreview = stage === "ready" && Boolean(preview);

  // Where the preview is, and whether it can go back or forward: told by a
  // script the gateway adds to preview pages (apps/web/micro-apps/gateway/src/preview.ts),
  // since the frame is another origin. Only its messages are heard.
  const frame = useRef<HTMLIFrameElement>(null);
  const [nav, setNav] = useState<{ path: string; canBack: boolean; canForward: boolean } | null>(null);
  const previewOrigin = preview ? new URL(preview).origin : null;
  useEffect(() => {
    if (!previewOrigin) return;
    const heard = (event: MessageEvent) => {
      if (event.origin !== previewOrigin || event.source !== frame.current?.contentWindow) return;
      const data = event.data as { source?: unknown; path?: unknown; canBack?: unknown; canForward?: unknown } | null;
      if (data?.source !== "casuro-preview" || typeof data.path !== "string") return;
      setNav({ path: data.path.slice(0, 300), canBack: data.canBack === true, canForward: data.canForward === true });
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, [previewOrigin]);
  // A file half written breaks the app for a moment: the frame hides the
  // error while the builder is at work, and shows what is left after it.
  const atWork = builderWorking || !session?.headCommit;
  // The page's own history moves the frame: the frame's navigations are the
  // newest entries of the tab's history, and the frame, being sandboxed, may
  // not traverse it. Only when the frame says it has somewhere to go, so
  // this never leaves the page.
  const go = (type: "back" | "forward") => {
    if (type === "back" && nav?.canBack) window.history.back();
    if (type === "forward" && nav?.canForward) window.history.forward();
  };
  const shownPath = showsPreview && nav && nav.path !== "/" ? nav.path : "";
  // The address bar's path, typed: the frame goes there, within the app.
  const goTo = (path: string) => {
    if (!previewOrigin || !frame.current) return;
    frame.current.src = `${previewOrigin}${path}`;
  };
  if (gone) return null;
  const phoneFrame = showsPreview && device === "phone";

  return (
    <div className="relative flex h-svh min-h-0 min-w-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <AppBar
          name={app?.name}
          status={app?.status}
          onOpenPanel={setPanel}
          isPlaybook={Boolean(data?.isPlaybook)}
          actions={
            <>
              {/* Turns the canvas over: the app's settings are on its back. */}
              <button
                type="button"
                onClick={() => setPanel(panel ? null : "settings")}
                aria-pressed={panel !== null}
                title={panel ? "Back to the app" : "Publish, playbook and settings"}
                className={cn(
                  "flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 pr-2.5 pl-2 text-[12px] font-medium text-casuro-dark outline-hidden transition-colors hover:bg-casuro-muted focus-visible:ring-2 focus-visible:ring-casuro-dark/25",
                  panel && "bg-casuro-muted",
                )}
              >
                {panel ? <X className="size-3.5" /> : <GearSix className="size-3.5" />}
                {panel ? "Back to app" : "Settings"}
              </button>
              {/* The way back to the chat once it is folded away. */}
              {!chatOpen && (
                <button
                  type="button"
                  onClick={() => setChatOpen(true)}
                  aria-label={builderWorking ? "Show the builder chat: the builder is building" : "Show the builder chat"}
                  title={builderWorking ? "The builder is building. Show the chat" : "Show the builder chat"}
                  className="hidden h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 pr-2.5 pl-1.5 transition-colors hover:bg-casuro-muted md:flex"
                >
                  {/* While it builds, the running status stands in for its face and name. */}
                  {builderWorking ? (
                    <span className="flex items-center gap-1 text-[12px] text-casuro-dark/60">
                      <ThinkingOrb state="working" size={20} className="-my-1 shrink-0" aria-hidden />
                      <ShimmerText>Building</ShimmerText>
                    </span>
                  ) : (
                    <AppBuilderMark appId={appId} />
                  )}
                </button>
              )}
              {/* On a phone, the chat and the window take turns. */}
              <div className="flex rounded-full bg-casuro-muted p-0.5 md:hidden" role="tablist" aria-label="Chat or app">
                {(["chat", "preview"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="tab"
                    aria-selected={phoneView === v}
                    onClick={() => setPhoneView(v)}
                    className={cn(
                      "h-6 rounded-full px-2.5 text-[12px]",
                      phoneView === v ? "bg-background font-medium text-casuro-dark" : "text-casuro-dark/60",
                    )}
                  >
                    {v === "chat" ? "Chat" : "App"}
                  </button>
                ))}
              </div>
            </>
          }
        />
        <AppSetupNotice appId={appId} error={app?.provisionError} />

        <div className="min-h-0 flex-1 px-3 pb-3">
          {data === undefined ? (
            <Skeleton className={cn(PANEL, "h-full w-full")} />
          ) : (
            // The canvas: the preview on its front, the app's settings on its
            // back. Both stay mounted, so the preview is still running when
            // it is turned back.
            <div className="relative h-full [perspective:2400px]">
            <div
              className={cn(
                "relative h-full w-full [transform-style:preserve-3d] motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-[cubic-bezier(0.32,0.72,0,1)]",
                panel && "[transform:rotateY(180deg)]",
              )}
            >
            <div
              inert={panel !== null}
              className={cn(PANEL, "absolute inset-0 flex flex-col overflow-hidden border border-casuro-dark/10 bg-background [backface-visibility:hidden]")}
            >
              {/* The window's bar: back and forward, where the preview is, its controls. */}
              <div className="grid h-9 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-casuro-dark/8 pr-1.5 pl-3">
                <div className="-ml-1.5 flex items-center gap-0.5">
                  <BarButton label="Back" disabled={!showsPreview || !nav?.canBack} onClick={() => go("back")}>
                    <ArrowLeft className="size-3.5" />
                  </BarButton>
                  <BarButton label="Forward" disabled={!showsPreview || !nav?.canForward} onClick={() => go("forward")}>
                    <ArrowRight className="size-3.5" />
                  </BarButton>
                </div>
                {/* Capped, so a deep page never squeezes the controls: long ids
                    are shortened and the rest is cut with an ellipsis; the full
                    address is in the tooltip. */}
                {preview && showsPreview ? (
                  <div className="max-w-[min(460px,44vw)] min-w-0">
                    <AddressField host={preview.replace(/^https:\/\//, "").replace(/\/$/, "")} path={shownPath} onGo={goTo} />
                  </div>
                ) : (
                  <span className="flex max-w-[min(420px,42vw)] min-w-0 items-center gap-1.5 text-[12px] text-casuro-dark/45">
                    {!building && preview ? <Globe className="size-3.5 shrink-0" aria-hidden /> : null}
                    <span className="min-w-0 truncate">
                      {!building && preview ? preview.replace(/^https:\/\//, "").replace(/\/$/, "") : "Preview"}
                    </span>
                  </span>
                )}
                <div className="flex min-w-0 items-center justify-end gap-0.5">
                  {showsPreview && (
                    <>
                      <BarButton label="Reload the preview" onClick={() => setFrameKey((k) => k + 1)}>
                        <ArrowClockwise className="size-3.5" />
                      </BarButton>
                      <BarButton
                        label="Desktop view"
                        active={device === "desktop"}
                        className="hidden md:flex"
                        onClick={() => setDevice("desktop")}
                      >
                        <Monitor className="size-3.5" />
                      </BarButton>
                      <BarButton
                        label="Phone view"
                        active={device === "phone"}
                        className="hidden md:flex"
                        onClick={() => setDevice("phone")}
                      >
                        <DeviceMobile className="size-3.5" />
                      </BarButton>
                      <a
                        href={preview ? `${preview.replace(/\/$/, "")}${shownPath}` : undefined}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Open the preview in a new tab"
                        title="Open the preview in a new tab"
                        className="hidden size-7 shrink-0 items-center justify-center rounded-md text-casuro-dark/55 transition-colors hover:bg-casuro-muted hover:text-casuro-dark md:flex"
                      >
                        <ArrowSquareOut className="size-3.5" />
                      </a>
                    </>
                  )}
                  {canPublish(session) && (
                    <Button
                      size="sm"
                      className="ml-1.5 h-6 rounded-full bg-casuro-yellow px-2.5 text-xs font-medium text-casuro-dark shadow-none hover:bg-casuro-yellow/85"
                      onClick={() => setPanel("publish")}
                    >
                      {app?.liveReleaseId ? "Update" : "Publish"}
                    </Button>
                  )}
                </div>
              </div>

              <div
                className={cn(
                  "min-h-0 flex-1",
                  phoneFrame &&
                    "flex items-center justify-center overflow-y-auto bg-[radial-gradient(theme(colors.border)_1px,transparent_1px)] bg-[size:16px_16px] p-6",
                )}
              >
                {building ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
                    <ClipMascot character={APP_BUILDER_CHARACTER} size={96} working label="The builder at work" />
                    <div className="text-[14px] font-medium text-casuro-dark">Building your app</div>
                    <div className="max-w-sm text-[13px] text-casuro-dark/55">
                      It appears here as soon as its first page works. Follow along in the chat.
                    </div>
                  </div>
                ) : stage !== "ready" ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[13px] text-casuro-dark/55">
                    {stage === "waking" ? (
                      <>
                        <CircleNotch className="size-5 animate-spin text-casuro-dark/40" />
                        <span>Starting the preview…</span>
                      </>
                    ) : (
                      <>
                        <span>The preview could not be started.</span>
                        <Button variant="casuroDark" size="sm" className="h-7 rounded-full text-xs" onClick={wake.retry}>
                          Try again
                        </Button>
                      </>
                    )}
                  </div>
                ) : preview ? (
                  <div
                    className={cn(
                      "h-full w-full",
                      phoneFrame &&
                        "h-[720px] max-h-full w-[375px] shrink-0 overflow-hidden rounded-[1.75rem] border-[6px] border-casuro-dark/85 bg-background shadow-2xl",
                    )}
                  >
                    <iframe
                      ref={frame}
                      key={`${frameKey}-${wake.reloads}`}
                      // Read by the gateway's script (micro-apps/gateway/src/preview.ts).
                      name={atWork ? BUILDING_FRAME : undefined}
                      src={preview}
                      title={`${app?.name ?? "App"} preview`}
                      className="h-full w-full border-0 bg-background"
                      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals"
                    />
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center p-8 text-center text-[13px] text-casuro-dark/55">
                    {session?.previewUrl
                      ? "The preview cannot be shown: the apps domain is not set up here."
                      : "The builder is at work. The preview appears here once it starts the app."}
                  </div>
                )}
              </div>
            </div>
            <div
              inert={panel === null}
              aria-hidden={panel === null}
              className={cn(PANEL, "absolute inset-0 overflow-hidden border border-casuro-dark/10 bg-background [backface-visibility:hidden] [transform:rotateY(180deg)]")}
            >
              <AppBackSide
                app={app}
                session={session}
                releases={releases}
                address={address}
                panel={shownPanel}
                isPlaybook={Boolean(data?.isPlaybook)}
                onOpen={setPanel}
                publishTab={publishTab}
                onPublishTab={(tab) => setPanel("publish", tab)}
                webhooks={data?.webhooks ?? null}
              />
            </div>
            </div>
            </div>
          )}
        </div>
      </div>

      <AppBuilderAside
        appId={appId}
        sessionId={session?._id ?? null}
        disabled={app?.status === "deleted"}
        open={chatOpen}
        width={chatWidth}
        onWidthChange={setChatWidth}
        onClose={() => setChatOpen(false)}
        onWorkingChange={setBuilderWorking}
        phoneShown={phoneView === "chat"}
      />
    </div>
  );
}
