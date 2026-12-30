import { useEffect, useRef, useState } from "react";
import type RFB from "@novnc/novnc";
import { Refresh } from "../icons";
import { IconButton } from "../kit";
import { cn } from "../lib";
import type { Screen, ScreenApi } from "../types";
import { Asleep, frameClass, screenClass, type Inside } from "./ComputerPanel";

// A cloud mate's screen, live, as the web app has it (apps/web/src/components/mates/mate-screen.tsx): a click in it takes
// the mouse and keyboard, which is how a mate gets signed in to a site. The main process holds the line and its password
// (electron/cloud/screen.cjs); noVNC draws here what comes through and sends back what is clicked and typed.

/** Before each new try after a drop: a screen comes and goes for a moment as the computer wakes. */
const AGAIN = [1000, 3000, 6000, 10_000];
/** The same while it has shown nothing yet. The server can go on calling a computer awake that is long gone, so it is asleep after these. */
const FIRST = [1000, 3000];

/** The main process's line in the shape of a WebSocket, which is what noVNC takes. */
function lineTo(api: ScreenApi, connection: number, early: (Uint8Array | null)[]) {
  let hear: ((e: { data: Uint8Array }) => void) | null = null;
  const line = {
    binaryType: "arraybuffer", protocol: "", readyState: "open",
    onopen: null, onerror: null, onclose: null as ((e: { code: number; reason: string }) => void) | null,
    get onmessage() { return hear; },
    // Whatever came before noVNC listened; not at once, since it is still setting itself up.
    set onmessage(cb) { hear = cb; if (cb) queueMicrotask(() => early.splice(0).forEach(line.take)); },
    send(bytes: Uint8Array | ArrayBuffer) { if (line.readyState === "open") void api.write(connection, new Uint8Array(bytes)).catch(() => {}); },
    close() { if (line.readyState === "closed") return; line.readyState = "closed"; void api.close(connection).catch(() => {}); queueMicrotask(() => line.onclose?.({ code: 1000, reason: "" })); },
    take(bytes: Uint8Array | null) {
      if (line.readyState === "closed") return;
      if (bytes) hear?.({ data: bytes });
      else { line.readyState = "closed"; line.onclose?.({ code: 1006, reason: "" }); }
    },
  };
  return line;
}

export default function CloudScreen({ mate, full, size }: Inside) {
  const api = window.api.screen, mateId = mate.id;
  const [screen, setScreen] = useState<Screen | null>(null), [phase, setPhase] = useState<"connecting" | "live" | "dropped" | "asleep">("connecting"), [tries, setTries] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const view = screen?.state === "ready" ? screen.view : null;

  useEffect(() => {
    if (!api) return;
    let gone = false, told = false;
    const off = api.onScreen((id, next) => { if (id === mateId) { told = true; setScreen(next); } });
    api.get(mateId).then((now) => { if (!gone && !told) setScreen(now); }, () => {});
    return () => { gone = true; off(); };
  }, [api, mateId]);

  useEffect(() => {
    const el = host.current;
    if (!api || view === null || !el) return;
    let gone = false, seen = false, tried = 0, timer = 0, rfb: RFB | null = null, stop = () => {};
    setPhase("connecting");

    const drop = () => {
      stop();
      rfb = null;
      if (gone) return;
      const wait = (seen ? AGAIN : FIRST)[tried++];
      if (wait === undefined) { setPhase(seen ? "dropped" : "asleep"); return; }
      setPhase("connecting");
      timer = window.setTimeout(() => void open(), wait);
    };
    const open = async () => {
      let line: ReturnType<typeof lineTo> | null = null, mine = 0;
      const early = new Map<number, (Uint8Array | null)[]>();
      const off = api.onData((connection, bytes) => {
        if (line) { if (connection === mine) line.take(bytes); } else early.set(connection, [...(early.get(connection) ?? []), bytes]);
      });
      stop = off;
      try {
        const { default: Client } = await import("@novnc/novnc");
        if (gone) return;
        mine = await api.connect(mateId);
        if (gone) { void api.close(mine).catch(() => {}); return; }
        line = lineTo(api, mine, early.get(mine) ?? []);
        const client = new Client(el, line);
        rfb = client;
        client.scaleViewport = true;
        client.background = "transparent";
        client.addEventListener("connect", () => { if (!gone && rfb === client) { tried = 0; seen = true; setPhase("live"); } });
        client.addEventListener("disconnect", () => { if (rfb === client) drop(); });
      } catch { off(); if (!gone) drop(); }
    };
    void open();
    return () => {
      gone = true;
      window.clearTimeout(timer);
      const was = rfb;
      rfb = null;
      try { was?.disconnect(); } catch { /* it had dropped already */ }
      stop();
    };
  }, [api, mateId, view, tries]);

  // At work again, it may have woken at the same address.
  const working = mate.status === "working";
  useEffect(() => { if (working && phase === "asleep") setTries((n) => n + 1); }, [working]); // not when it falls asleep: that would try for ever

  return <>
    {/* Over the whole window its top row moves the window, and is where the system's buttons are. */}
    {full && <div className="drag h-8 shrink-0" />}
    <div className={cn(frameClass, "group mt-2", full ? "bg-black!" : view !== null && phase !== "asleep" && screenClass)}>
      {view === null ? <Asleep mate={mate} starting={screen ? screen.state === "starting" : mate.status === "working"} /> : <>
        <div ref={host} aria-label={`${mate.name}'s screen`} className="absolute inset-0" />
        {phase === "asleep" ? <div className="absolute inset-0 bg-casuro-muted dark:bg-muted"><Asleep mate={mate} /></div> : phase !== "live" && (
          <p role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center bg-casuro-muted px-5 text-center leading-5 text-muted-foreground dark:bg-muted">
            {phase === "connecting" ? "Connecting to the screen…" : "The screen dropped."}
          </p>
        )}
      </>}
      {(view !== null || full) && (
        <div className={cn("absolute top-2 right-2 flex gap-1 rounded-lg bg-background/80 transition-opacity focus-within:opacity-100 group-hover:opacity-100", phase === "live" && view !== null && "opacity-0")}>
          {view !== null && <IconButton className="size-7!" label="Reconnect" onClick={() => setTries((n) => n + 1)}><Refresh size={14} /></IconButton>}
          {size}
        </div>
      )}
    </div>
  </>;
}
