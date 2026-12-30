import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Portrait } from "../Avatar";
import { useCan } from "../cloud";
import { useScene } from "../first/scene";
import { ArrowLeft, ArrowRight, Globe, Loader, Lock, Maximize, Minimize, Refresh } from "../icons";
import { Button, IconButton } from "../kit";
import { attempt, cn, errorText } from "../lib";
import { useAppState, useMate } from "../panes";
import type { Login, Mate, Page, Rect } from "../types";
import CloudScreen from "./CloudScreen";
import { SignInHere, useEnded } from "./ended";

// A mate's computer, in the web app's frame (apps/web/src/components/mates/mate-screen.tsx): on this Mac its live
// page, on Mates Cloud its screen (CloudScreen.tsx). `Inside` is all that differs.

/** `full`: over the whole window. `size`: the button that changes that, for the inside to place. */
export type Inside = { mate: Mate; covered: boolean; full: boolean; size: ReactNode };

// Each mate's page and question as last told, for a panel opened after it was. Heard from the start of the app:
// preload.cjs puts window.api there first, and only the stand-in used while developing comes later.
const pages = new Map<string, Page>(), asks = new Map<string, Login>();
let listening = false;
function listen() {
  if (listening || !window.api) return;
  listening = true;
  window.api.browser.onPage((id, page) => { pages.set(id, page); });
  window.api.logins.onAsk((id, ask) => { if (ask) asks.set(id, ask); else asks.delete(id); });
}
listen();

export default function ComputerPanel({ mateId, covered }: { mateId: string; covered: boolean }) {
  const mate = useMate(mateId);
  return mate ? <Computer key={mateId} mate={mate} covered={covered} /> : null;
}

function Computer({ mate, covered }: { mate: Mate; covered: boolean }) {
  const [full, setFull] = useState(false), { browser } = useCan(mate.id), { needs } = useAppState();
  const need = needs.find((n) => n.mateId === mate.id && n.kind === "takeover"), away = useEnded() && !browser, Inside = browser ? MacPage : CloudScreen;
  const scene = useScene();
  const words = full ? "Exit full screen" : "Open full screen";
  const answer = (say: "yes" | "no") => { if (need) void attempt(window.api.answer(need.id, { answer: say })); };
  return (
    <section aria-label="Computer" className={cn("flex min-h-0 flex-col", full ? "fixed inset-0 z-40 bg-sidebar" : "h-full")}
      onKeyDown={(e: KeyboardEvent) => { if (full && e.key === "Escape" && !e.defaultPrevented) setFull(false); }}>
      {away ? <div className={cn(frameClass, "mt-2 flex items-center justify-center")}><SignInHere /></div> : scene ? <div className={cn(frameClass, screenClass, "mt-2")}>{scene.screen}</div> : <Inside mate={mate} covered={covered} full={full} size={<IconButton className="size-7!" label={words} onClick={() => setFull(!full)}>{full ? <Minimize size={14} /> : <Maximize size={14} />}</IconButton>} />}
      <div className="flex min-h-9 shrink-0 items-center gap-1 px-3.5 py-1 text-xs">
        {need ? <>
          <p data-selectable title={need.title} className="min-w-0 flex-1 truncate text-[13px]">{need.title}</p>
          <Button kind="plain" small onClick={() => answer("no")}>Skip</Button>
          <Button small onClick={() => answer("yes")}>I'm done</Button>
        </> : (
          <p className="flex w-full min-w-0 items-center justify-center gap-1.5 text-muted-foreground">
            {mate.status === "working" ? <><Loader size={12} className="animate-spin text-agent-working" /><span className="truncate">{mate.doing || "Working"}</span></> : <span className="truncate">{mate.name}'s screen</span>}
          </p>
        )}
      </div>
    </section>
  );
}

/** What the screen lies in. The live page is a view of the system's over this element, rounded alike in browser.cjs. */
export const frameClass = "relative mx-2 min-h-0 flex-1 overflow-hidden rounded-[10px] bg-casuro-muted ring-1 ring-border dark:bg-muted";
/** A cloud mate's screen, which has a shape of its own. */
export const screenClass = "aspect-16/10 flex-none!";
/** While there is nothing to show. */
export const Asleep = ({ mate, starting }: { mate: Mate; starting?: boolean }) => (
  <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-hidden px-5 text-center">
    <Portrait face={mate.face} avatar={mate.avatar} at="laptop" size={160} />
    <p className={cn("max-w-56 leading-5", !starting && "text-muted-foreground")}>{starting ? `Starting ${mate.name}'s computer…` : "Asleep"}</p>
  </div>
);

/** "example.com" as a full address, or null when it is not a web address. Nothing is searched for. */
export function webAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  const near = /^(localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(text);
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `${near ? "http" : "https"}://${text}`;
  if (!URL.canParse(full)) return null;
  const url = new URL(full), host = url.hostname;
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  const known = host === "localhost" || host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host) || /^([^.]+\.)+(?=[^.]*[a-z])[^.]{2,}\.?$/i.test(host);
  return known ? url.href : null;
}

const hasPage = (page: Page | undefined) => !!page?.url && page.url !== "about:blank";

/**
 * Keeps a live page exactly over an element. Where it is gets read when something changes
 * size, and then frame by frame until it holds still, so a move or a slide is followed too.
 */
export function useLivePage(ref: RefObject<HTMLElement | null>, on: boolean, /** Stays the same function while it is for the same page. */ show: (rect: Rect | null) => void) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    let last = "", frame = 0, still = 0;
    const measure = () => {
      const r = el.getBoundingClientRect(), x = Math.round(r.left), y = Math.round(r.top);
      const width = Math.round(r.right) - x, height = Math.round(r.bottom) - y;
      const rect = width > 0 && height > 0 ? { x, y, width, height } : null;
      const key = rect ? `${x},${y},${width},${height}` : "none";
      if (key === last) { still++; return; }
      last = key; still = 0;
      show(rect);
    };
    const follow = () => { measure(); frame = still < 12 ? requestAnimationFrame(follow) : 0; };
    const wake = () => { still = 0; if (!frame) frame = requestAnimationFrame(follow); };

    // From the next frame, not now: the frame around this panel has yet to settle its own width.
    wake();
    const sizes = new ResizeObserver(wake);
    // Its neighbours too: one of them growing can move it without changing its size.
    for (let at: HTMLElement | null = el; at && at !== document.body; at = at.parentElement) {
      sizes.observe(at);
      for (const beside of at.parentElement?.children ?? []) sizes.observe(beside);
    }
    const signs = ["transitionrun", "transitionend", "animationstart", "animationend"] as const;
    window.addEventListener("resize", wake);
    window.addEventListener("scroll", wake, true);
    signs.forEach((s) => document.addEventListener(s, wake));
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      window.removeEventListener("resize", wake);
      window.removeEventListener("scroll", wake, true);
      signs.forEach((s) => document.removeEventListener(s, wake));
      if (last && last !== "none") show(null);
    };
  }, [ref, on, show]);
}

/** The person just signed in on this page. Above the page, which gives it the room: nothing drawn here can lie over it. */
function SaveLogin({ mateId }: { mateId: string }) {
  const [ask, setAsk] = useState(() => { listen(); return asks.get(mateId) ?? null; }), [busy, setBusy] = useState(false);
  useEffect(() => window.api.logins.onAsk((id, next) => { if (id === mateId) setAsk(next); }), [mateId]);
  if (!ask) return null;
  const answer = async (save: boolean) => {
    setBusy(true);
    if (await attempt(window.api.logins.answer(mateId, save))) {
      if (asks.get(mateId) === ask) asks.delete(mateId);
      setAsk((now) => (now === ask ? null : now)); // another may have come meanwhile
    }
    setBusy(false);
  };
  const what = ask.username ? `${ask.site} \u00b7 ${ask.username}` : ask.site;
  return (
    <div className="@container mx-2 mb-2 shrink-0">
      {/* The buttons go under the words, beside the question, or beside both, as there is room. */}
      <div role="group" aria-label="Save this login for your mates?" className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center rounded-[10px] bg-casuro-muted px-2.5 py-2 dark:bg-muted">
        <Lock size={14} className="col-1 row-[1/3] mr-2 text-muted-foreground @min-[325px]:row-1 @min-[500px]:row-[1/3]" />
        <div role="status" className="contents">
          <p className="col-[2/4] row-1 truncate leading-[18px] font-medium @min-[325px]:col-2">Save this login for your mates?</p>
          <p data-selectable title={what} className="col-[2/4] row-2 truncate text-xs leading-4 text-muted-foreground @min-[500px]:col-2">{what}</p>
        </div>
        <div className="col-[1/4] row-3 mt-1.5 flex items-center gap-1 justify-self-end @min-[325px]:col-3 @min-[325px]:row-1 @min-[325px]:mt-0 @min-[325px]:ml-0.5 @min-[500px]:row-[1/3] @min-[500px]:ml-2">
          <Button kind="plain" small disabled={busy} onClick={() => void answer(false)}>Not now</Button>
          <Button small disabled={busy} onClick={() => void answer(true)}>Save</Button>
        </div>
      </div>
    </div>
  );
}

function MacPage({ mate, covered, full, size }: Inside) {
  const mateId = mate.id;
  const [page, setPage] = useState(() => { listen(); return pages.get(mateId); });
  // What is being typed, and then the address asked for until the page says where it is.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState(""), [typing, setTyping] = useState(false);
  const box = useRef<HTMLInputElement>(null), place = useRef<HTMLDivElement>(null);
  const asked = useRef<string | null>(null);

  // Once the whole address is in the box, and only as it is entered.
  useLayoutEffect(() => { if (typing) box.current?.select(); }, [typing]);

  useEffect(() => window.api.browser.onPage((id, next) => {
    if (id !== mateId) return;
    setPage(next);
    if (asked.current !== null && (!next.loading || next.url !== asked.current)) { asked.current = null; setDraft(null); }
  }), [mateId]);

  useEffect(() => {
    if (pages.has(mateId)) return;
    let gone = false;
    window.api.browser.page(mateId).then((p) => { if (!gone) setPage((was) => was ?? p); }, () => {});
    return () => { gone = true; };
  }, [mateId]);

  // A page nobody has told us of yet may still be open: only one known to be blank is left out.
  const show = useCallback((rect: Rect | null) => { void window.api.browser.show(mateId, rect).catch(() => {}); }, [mateId]);
  useLivePage(place, !covered && (!page || hasPage(page)), show);

  const go = async (where: string) => {
    setError("");
    try { await window.api.browser.go(mateId, where); } catch (e) { asked.current = null; setError(errorText(e)); }
  };
  const open = () => {
    const url = webAddress(draft ?? page?.url ?? "");
    if (!url) { setError("That is not a web address."); return; }
    asked.current = page?.url ?? "";
    setDraft(url);
    box.current?.blur();
    void go(url);
  };

  const shown = hasPage(page) ? page!.url : "";
  // At rest the address goes without what every address has. In use it is whole, to be copied or changed.
  const brief = shown.replace(/^https:\/\/(www\.)?/, "").replace(/^([^/?#]+)\/$/, "$1");
  return (
    <>
      <div className="shrink-0">
        {/* Over the whole window it is the top row: it moves the window, and leaves room for its buttons. */}
        <div className={cn("flex items-center gap-0.5 pr-2", full ? "drag h-10 pl-[76px] in-data-full:pl-2" : "h-11 pl-2")}>
          <form noValidate className="flex min-w-0 flex-1 items-center gap-0.5" onSubmit={(e) => { e.preventDefault(); open(); }}>
            <IconButton className="size-7! rounded-md!" label="Back" disabled={!page?.canBack} onClick={() => void go("back")}><ArrowLeft size={14} /></IconButton>
            <IconButton className="size-7! rounded-md!" label="Forward" disabled={!page?.canForward} onClick={() => void go("forward")}><ArrowRight size={14} /></IconButton>
            <IconButton className="size-7! rounded-md!" label="Reload" disabled={!hasPage(page)} onClick={() => void go("reload")}>
              {page?.loading ? <Loader size={14} className="animate-spin" /> : <Refresh size={14} />}
            </IconButton>
            {/* Orca's address field (MIT): browser-pane/assemble-chrome/address-bar/BrowserAddressBar.tsx. */}
            <label className="ml-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-transparent bg-casuro-muted-strong px-2 transition-colors focus-within:border-ring dark:bg-muted">
              <Globe size={14} className="shrink-0 text-muted-foreground" />
              <input ref={box} value={draft ?? (typing ? shown : brief)} aria-label="Web address" placeholder="example.com" inputMode="url"
                spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
                aria-invalid={!!error} aria-describedby={error ? "address-error" : undefined}
                className="plain-focus h-full min-w-0 flex-1 bg-transparent text-ellipsis"
                onFocus={() => setTyping(true)}
                onChange={(e) => { asked.current = null; setDraft(e.target.value); setError(""); }}
                onBlur={() => { setTyping(false); if (asked.current === null && !draft?.trim()) setDraft(null); }}
                onKeyDown={(e) => { if (e.key === "Escape" && draft !== null) { e.stopPropagation(); asked.current = null; setDraft(null); setError(""); } }} />
            </label>
          </form>
          {size}
        </div>
        {error && <p id="address-error" role="alert" data-selectable className="px-3 pb-2 text-[12px] leading-4 break-words text-destructive">{error}</p>}
      </div>
      <SaveLogin mateId={mateId} />
      <div ref={place} role="group" aria-label={page?.title || "Page"} aria-busy={page?.loading || undefined} className={frameClass}>
        {page && !hasPage(page) && <Asleep mate={mate} starting={page.loading} />}
      </div>
    </>
  );
}
