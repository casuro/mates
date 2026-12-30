"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { ArrowClockwise, ArrowsIn, ArrowsOut, Keyboard } from "@phosphor-icons/react/ssr";
import type RFB from "@novnc/novnc";
import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import { MateAvatar } from "./mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { cn } from "@/lib/utils";

// The mate's screen: its own view on the owner's desktop (one computer,
// shared by all their mates; a display and a Chrome window per mate),
// streamed over VNC. The stream is interactive: click into it to take
// the mouse and keyboard, which is how a mate gets logged into a site.
// Off while the computer is asleep; it wakes when the mate needs it.
//
// The VNC client runs in this page rather than in noVNC's own page in an
// iframe. That page is cross-origin, so nothing here could reach into it,
// and two things a phone needs live inside it: the only way to open a
// phone's keyboard is to focus a text field, and noVNC keeps its field
// behind a drawer handle too small to find. With the client here, the
// keyboard button focuses a field of ours and forwards what is typed.
//
// Full screen uses the Fullscreen API where the browser has it. iPhone
// Safari has none for anything but video, so the fallback is the same
// frame pinned over the whole viewport, which is what full screen looks
// like from the user's side anyway.

type Phase = "connecting" | "live" | "dropped";

// How long to wait before each reconnect after a drop. The sandbox's
// stream comes and goes for a moment when the desktop wakes or a view
// moves; the owner should not have to press anything for that.
const RETRY_DELAYS_MS = [1_000, 3_000, 6_000, 10_000];

/** Where the stream's noVNC page points: its websocket, and the password it carries. */
function endpointOf(streamUrl: string): { ws: string; password?: string } {
  const url = new URL(streamUrl);
  return {
    ws: `wss://${url.host}/websockify`,
    password: url.searchParams.get("password") ?? undefined,
  };
}

// Keys a phone keyboard reports by name rather than as text.
const NAMED_KEYS: Record<string, string> = {
  Enter: "XK_Return",
  Backspace: "XK_BackSpace",
  Tab: "XK_Tab",
  Escape: "XK_Escape",
  Delete: "XK_Delete",
  ArrowLeft: "XK_Left",
  ArrowRight: "XK_Right",
  ArrowUp: "XK_Up",
  ArrowDown: "XK_Down",
  Home: "XK_Home",
  End: "XK_End",
};

export function MateScreen({ mate, busy }: { mate: Doc<"mates">; busy: boolean }) {
  const mateName = mate.name;
  const mateShape = mate.shape;
  const workspace = useQuery(api.mates.workspace.getMine, { organizationId: mate.organizationId });
  // Bumped to reconnect when the stream dropped.
  const [reloads, setReloads] = useState(0);
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const isFullscreen = nativeFullscreen || pinned;

  // The computer must be up and this mate's view reported; a view is only
  // valid for the computer it was made on, so it is checked against the
  // computer's own last report.
  const streamUrl = mate.screen?.streamUrl;
  const live =
    workspace?.status === "running" &&
    streamUrl &&
    workspace.sandboxId &&
    streamUrl.includes(workspace.sandboxId)
      ? streamUrl
      : null;
  // Starting is what the computer reports, not what the mate is doing: a
  // turn that never touches the desktop leaves it asleep, and saying it was
  // starting was a lie. The one inference kept: the computer is up, this
  // mate's view is not attached yet, and a turn is running, so the screen
  // is on its way.
  const starting =
    workspace?.status === "starting" || (workspace?.status === "running" && !live && busy);

  // One client per stream and per reconnect. Loaded on demand: the module
  // touches the window at import, and this page also renders on the server.
  //
  // Events are taken only from the client this effect made: a superseded
  // client (development mounts twice; a reconnect replaces one) still
  // fires its disconnect after the next one connected, and taking that
  // as the current state showed a live screen as dropped. A drop tries
  // again on a short schedule before it is reported; a stream that stays
  // down is what the message is for.
  useEffect(() => {
    const host = hostRef.current;
    if (!live || !host) return;
    let rfb: RFB | undefined;
    let cancelled = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setPhase("connecting");

    const connect = async () => {
      const [{ default: Client }, { initLogging }] = await Promise.all([
        import("@novnc/novnc"),
        import("@novnc/novnc/core/util/logging.js"),
      ]);
      // noVNC reports every failed or dropped connection, and the
      // disconnect of a client that already dropped, as a console error,
      // which the dev overlay shows as a page error. A stream that comes
      // and goes is expected here and traced below instead.
      initLogging("none");
      if (cancelled) return;
      const { ws, password } = endpointOf(live);
      const client = new Client(host, ws, { credentials: { password } });
      client.scaleViewport = true;
      client.background = "#000";
      client.addEventListener("connect", () => {
        if (cancelled || client !== rfb) return;
        attempt = 0;
        setPhase("live");
      });
      client.addEventListener("disconnect", (e: Event) => {
        if (cancelled || client !== rfb) return;
        const clean = (e as CustomEvent<{ clean: boolean }>).detail?.clean;
        const delay = RETRY_DELAYS_MS[attempt];
        // Kept on purpose: the one trace of why a live screen went away.
        // eslint-disable-next-line no-console
        console.warn(
          `[mate-screen] stream ${clean ? "closed" : "dropped"};` +
            (delay === undefined ? " giving up" : ` reconnecting in ${delay}ms`),
        );
        if (delay === undefined) {
          setPhase("dropped");
          return;
        }
        attempt += 1;
        setPhase("connecting");
        retryTimer = setTimeout(() => void connect(), delay);
      });
      rfb = client;
      rfbRef.current = client;
    };
    void connect();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      rfbRef.current = null;
      // A client that already dropped throws on disconnect; nothing to do.
      try {
        rfb?.disconnect();
      } catch {
        // already gone
      }
    };
  }, [live, reloads]);

  // Track native full screen from the document, so leaving with Escape
  // (which fires no click) still updates the icon.
  useEffect(() => {
    const onChange = () => setNativeFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Escape leaves the pinned fallback the way it leaves native full screen.
  useEffect(() => {
    if (!pinned) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinned(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pinned]);

  const toggleFullscreen = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (pinned) {
      setPinned(false);
      return;
    }
    // No API, or one that refuses: pin the frame over the viewport instead.
    if (typeof el.requestFullscreen !== "function") {
      setPinned(true);
      return;
    }
    el.requestFullscreen().catch(() => setPinned(true));
  }, [pinned]);

  // The text field the keyboard button focuses. Whatever the phone types
  // into it is forwarded as key presses and the field is emptied again;
  // named keys (Enter, Backspace, arrows) arrive as keydown and are sent
  // from there, then swallowed so they do not also edit the field.
  const sendText = useCallback(async (text: string) => {
    const rfb = rfbRef.current;
    if (!rfb || !text) return;
    const { default: keysyms } = await import("@novnc/novnc/core/input/keysymdef.js");
    for (const char of text) {
      const keysym = keysyms.lookup(char.codePointAt(0) ?? 0);
      if (!keysym) continue;
      rfb.sendKey(keysym, null, true);
      rfb.sendKey(keysym, null, false);
    }
  }, []);

  const onInput = useCallback(() => {
    const field = inputRef.current;
    if (!field) return;
    const typed = field.value;
    field.value = "";
    void sendText(typed);
  }, [sendText]);

  const onKeyDown = useCallback(async (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const name = NAMED_KEYS[e.key];
    const rfb = rfbRef.current;
    if (!name || !rfb) return;
    e.preventDefault();
    const { default: KeyTable } = await import("@novnc/novnc/core/input/keysym.js");
    const keysym = KeyTable[name];
    rfb.sendKey(keysym, e.code || null, true);
    rfb.sendKey(keysym, e.code || null, false);
  }, []);

  const openKeyboard = useCallback(() => {
    inputRef.current?.focus();
  }, []);

  const control =
    "flex size-7 cursor-pointer items-center justify-center rounded-full bg-background/80 text-casuro-dark shadow-sm backdrop-blur transition-colors hover:bg-background";

  return (
    <div
      ref={frameRef}
      className={cn(
        "group relative w-full overflow-hidden bg-casuro-muted",
        // Full screen fills the display, natively or pinned; out of it, the
        // frame is the 16:10 preview.
        isFullscreen ? "bg-black" : "aspect-video rounded-xl shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)] md:aspect-16/10",
        pinned && "fixed inset-0 z-50 h-[100dvh]",
      )}
    >
      {live ? (
        <>
          <div ref={hostRef} className="absolute inset-0" />
          {phase !== "live" && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-casuro-muted/70 text-sm text-muted-foreground backdrop-blur-sm">
              {phase === "connecting"
                ? "Connecting to the screen…"
                : "The screen dropped. Reconnect to pick it up, or send a message if the computer went to sleep."}
            </div>
          )}
          {/*
            A real text field, inside the viewport and technically visible,
            since a phone only opens its keyboard for one it can focus.
          */}
          <textarea
            ref={inputRef}
            aria-label="Type on the screen"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onInput={onInput}
            onKeyDown={onKeyDown}
            className="absolute bottom-0 left-0 size-px opacity-0"
          />
          {/* Always visible on a touch screen, which has no hover. */}
          <div className="absolute top-2 right-2 flex items-center gap-1.5 opacity-100 transition-opacity focus-within:opacity-100 md:opacity-0 md:group-hover:opacity-100">
            <button
              type="button"
              onClick={openKeyboard}
              title="Type on the screen"
              aria-label="Type on the screen"
              className={cn(control, "md:hidden")}
            >
              <Keyboard className="size-3.5" weight="bold" />
            </button>
            <button
              type="button"
              onClick={() => setReloads((n) => n + 1)}
              title="Reconnect to the screen"
              aria-label="Reconnect to the screen"
              className={control}
            >
              <ArrowClockwise className="size-3.5" weight="bold" />
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? "Exit full screen" : "Open full screen"}
              aria-label={isFullscreen ? "Exit full screen" : "Open full screen"}
              className={control}
            >
              {isFullscreen ? (
                <ArrowsIn className="size-3.5" weight="bold" />
              ) : (
                <ArrowsOut className="size-3.5" weight="bold" />
              )}
            </button>
          </div>
        </>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-casuro-muted">
          <MateAvatar
            name={mateName}
            shape={mateShape}
            avatar={avatarOf(mate)}
            portrait="laptop"
            size={56}
            working={starting}
            frozen={false}
          />
          <p className={cn("px-4 text-center text-sm", starting ? "text-casuro-dark" : "text-muted-foreground")}>
            {workspace === undefined
              ? ""
              : starting
                ? `Starting ${mateName}'s computer…`
                : `The computer is asleep. It wakes up when ${mateName} needs it.`}
          </p>
        </div>
      )}
    </div>
  );
}
