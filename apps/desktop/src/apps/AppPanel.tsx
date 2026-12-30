// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): browser-pane/assemble-chrome/address-bar/BrowserAddressBar.tsx.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Portrait } from "../Avatar";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronUp, Cloud, Cpu, Globe, Laptop, Loader, Maximize, Memory, Minimize, PanelRight, Play, Refresh, Stop } from "../icons";
import { Button, IconButton, Menu, type MenuItem } from "../kit";
import { attempt, cn, errorText, useCovered } from "../lib";
import { frameClass, useLivePage } from "../panels/ComputerPanel";
import { SignInHere, useStill } from "../panels/ended";
import { togglePanel } from "../panes";
import { Meter } from "../settings/kit";
import { frameButton } from "../Shell";
import type { AppKit, AppRow, AppView, Rect } from "../types";
import { publish } from "./ask";
import { useWithAccount } from "./account";
import { useAppRow, useAppView, usePreviewPage } from "./data";

/** Behind a menu or a dialog the page must be away: a picture of it stands there meanwhile. `away`: the view may go. */
function useStillPage(key: string, on: boolean, covered: boolean) {
  const [picture, setPicture] = useState<string | null>(null), [away, setAway] = useState(false);
  useEffect(() => { setPicture(null); }, [key, on]);
  useEffect(() => {
    if (!covered) { setAway(false); return; }
    let here = true;
    const take = async () => {
      const src = on ? await window.api.apps.preview.still(key) : null;
      if (src) { const img = new Image(); img.src = src; await img.decode(); }
      return src;
    };
    void Promise.race([take().catch(() => null), new Promise<null>((r) => setTimeout(r, 300, null))]).then((src) => { if (here) { setPicture(src); setAway(true); } });
    return () => { here = false; };
  }, [key, on, covered]);
  return { picture, away };
}

/** What its copy on this Mac uses, as the sidebar shows what the plans have used (Usage.tsx). */
function Running({ id }: { id: string }) {
  const [use, setUse] = useState<{ memory: number; cpu: number } | null>(null);
  useEffect(() => {
    let on = true;
    const ask = () => { if (document.hasFocus()) void window.api.apps.preview.usage(id).then((u) => { if (on) setUse(u); }, () => {}); };
    ask();
    const timer = setInterval(ask, 5000);
    window.addEventListener("focus", ask);
    return () => { on = false; clearInterval(timer); window.removeEventListener("focus", ask); };
  }, [id]);
  const big = !!use && use.memory >= 999.5e6, unit = "text-[0.82em] opacity-70";
  return use && (
    <span className="hidden shrink-0 items-center gap-2.5 pr-1 text-foreground tabular-nums @min-[310px]:flex">
      <span title="Memory" className="flex items-center gap-[5px]"><Memory size={13} className="text-muted-foreground" /><span className="min-w-[34px]">{big ? (use.memory / 1e9).toFixed(1) : Math.round(use.memory / 1e6)}<span className={unit}> {big ? "GB" : "MB"}</span></span></span>
      <span title="Processor" className="flex items-center gap-[5px]"><Cpu size={13} className="text-muted-foreground" /><span className="min-w-[20px]">{Math.round(use.cpu)}<span className={unit}>%</span></span></span>
    </span>
  );
}

const STEPS = { building: "Building", migrating: "Migrating", starting: "Starting" };

/** The first app built on this Mac: its tools come once, and it goes on by itself after them. */
function Setup({ kit, builder }: { kit: AppKit; builder: AppView["builder"] }) {
  const part = kit.is === "downloading" && kit.total ? Math.floor((kit.done / kit.total) * 100) : 0;
  return <>
    <Portrait face={builder.face} avatar={builder.avatar} at="laptop" size={160} />
    {kit.is === "downloading" ? <div role="status" className="flex h-[60px] w-[200px] flex-col justify-center gap-2"><Meter used={part} plain className="w-full" /><p className="flex justify-between text-xs tabular-nums"><span>Downloading</span><span>{part}%</span></p></div>
      : <div className="flex h-[60px] flex-col items-center justify-between"><p data-selectable className="line-clamp-2 max-w-64 text-foreground [overflow-wrap:anywhere]">{kit.is === "failed" ? kit.why : "Tools for building apps"}</p><Button className="shrink-0" onClick={() => void attempt(window.api.apps.getKit())}>{kit.is === "failed" ? "Try again" : "Download"}</Button></div>}
  </>;
}

/** The panel at the right while an app is in front: its working copy, live, with what its people have under it. */
export function AppPanel({ appId }: { appId: string }) {
  const app = useAppRow(appId), view = useAppView(appId);
  return <aside aria-label="Preview" className="flex min-h-0 min-w-0 flex-1 flex-col">{app && <Preview key={appId} app={app} view={view} />}</aside>;
}

function Preview({ app, view }: { app: AppRow; view?: AppView }) {
  const [wantsLive, setWantsLive] = useState(false);
  const { id, url, where } = app, live = url !== null && app.status !== "paused", onLive = wantsLive && live, key = onLive ? `${id}:live` : id, stopped = !onLive && view?.preview === "stopped";
  const ended = useStill(where), account = useWithAccount(), covered = useCovered(), page = usePreviewPage(key), place = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false), [error, setError] = useState(""), [came, setCame] = useState(false);
  const ready = !ended && (onLive || (!view?.kit && view?.preview === "ready")), shown = ready && !error;
  // Its own answer says how it went: until then, and after a failure, what is drawn under the view is seen.
  const show = useCallback((rect: Rect | null) => { window.api.apps.preview.show(key, rect).then(() => { if (rect) setCame(true); }, (e) => { if (rect) { setCame(false); setError(errorText(e)); } }); }, [key, where, onLive && view?.version]); // it moved: its view there is gone, and this one is another. Another version is live: it is read anew
  const { picture, away } = useStillPage(key, shown && came, covered);
  useLivePage(place, shown && !(covered && away), show);
  useEffect(() => { setError(""); setCame(false); }, [ready, key]);
  const again = () => { setError(""); void attempt(window.api.apps.preview.reload(key)); };
  const go = (where: string) => void attempt(window.api.apps.preview.go(key, where));
  const base = (onLive ? url : view?.previewUrl) ?? null, outside = onLive || where === "mac" ? base : null;

  // Its page crashed after it came: the view is away, and what is under it is seen.
  const gone = shown && came && page !== undefined && !page.url && !page.loading;
  const failed = <><p data-selectable className="max-w-64 [overflow-wrap:anywhere]">{error || (gone ? "The preview could not be opened." : "The preview could not be started.")}</p><Button kind="quiet" small onClick={again}>Try again</Button></>;
  const stillPage = picture && <img src={picture} alt="" className="absolute inset-0 size-full object-cover object-left-top" />;
  const starting = <><Loader size={16} className="animate-spin" /><p>Starting the preview…</p></>;
  const start = () => void attempt(window.api.apps.preview.start(id)), stop = () => void attempt(window.api.apps.preview.stop(id));
  let under: ReactNode;
  if (ended) under = <SignInHere />;
  else if (onLive) under = error || gone ? failed : came ? stillPage : starting;
  else if (view?.problem) under = <p>There is no preview yet</p>; // what went wrong stands over the prompt box, with its way on (AppTab.tsx)
  else if (!view) under = starting;
  else if (view.kit) under = <Setup kit={view.kit} builder={view.builder} />;
  else if (view.preview === "building") under = <BuildingApp builder={view.builder} />;
  else if (stopped) under = <><Portrait face={view.builder.face} avatar={view.builder.avatar} at="laptop" size={160} /><Button kind="quiet" small onClick={start}>Start</Button></>;
  else if (error || gone || view.preview === "failed") under = failed;
  else if (shown && came) under = stillPage;
  else under = starting;

  // What the panel shows: the working copy, where it is, or what is live.
  const I = where === "mac" ? Laptop : Cloud, number = view?.version ? `Live v${view.version}` : "Live", shows = onLive ? number : "Preview";
  const runsHere = where === "mac" && !!view && !view.kit && view.preview !== "building";
  const choices: MenuItem[] = [
    { label: "Preview", icon: <I size={14} />, checked: !onLive, onPick: () => setWantsLive(false) },
    ...(live ? [{ label: number, icon: <Globe size={14} />, checked: onLive, onPick: () => setWantsLive(true) }] : []),
  ];

  return (
    <PanelView full={full} onFull={setFull} onHide={togglePanel} title={page?.title} busy={!ready && !ended && !stopped} place={place} under={under}
      back={shown && page?.canBack ? () => go("back") : undefined} forward={shown && page?.canForward ? () => go("forward") : undefined} reload={ready ? again : undefined} loading={shown && page?.loading}
      base={base} at={shown ? page?.url ?? "" : ""} onGo={go}
      out={{ label: outside || where === "mac" ? "Open in browser" : "Open on the web", onClick: !outside && (ended || where === "mac") ? undefined : () => void attempt(outside ? window.api.openLink(outside) : window.api.apps.openWeb(id)) }}
      shows={shows} choices={choices} publishing={ended ? null : view?.publishing}
      runs={runsHere && !onLive && <span role="group" aria-label="Preview on this Mac" className="flex h-[22px] shrink-0 items-center">
        {view.preview === "ready" || view.preview === "waking" ? <IconButton label="Stop" className="size-[22px]" onClick={stop}><Stop size={10} /></IconButton> : <IconButton label="Start" className="size-[22px]" onClick={start}><Play size={12} /></IconButton>}
      </span>}
      foot={<>
        {runsHere && !onLive && view.preview === "ready" && !account.waiting && <Running id={id} />}
        {account.waiting ? <><span className="shrink-0 text-muted-foreground">Finish in your browser</span><Button kind="plain" small onClick={account.cancel}>Cancel</Button></>
          : view && !ended && (view.canPublish || view.publishing) && <PublishButton again={!!view.version} disabled={!view.canPublish} onClick={() => account.run(() => void publish(id))} />}
      </>} />
  );
}

export const PublishButton = ({ again, ...props }: { again: boolean; disabled?: boolean; onClick?: () => void }) => <Button small className="h-[22px]" {...props}>{again ? "Update" : "Publish"}</Button>;

/** How the panel is drawn, from what it is told alone: the first steps (first/scenes/Apps.tsx) draw it too. A button without its way on is off. */
export function PanelView({ full = false, onFull, onHide, title, busy, place, under, back, forward, reload, loading, base, at, onGo, out, shows, choices, publishing, runs, foot }: {
  full?: boolean; onFull: (full: boolean) => void; onHide: () => void; title?: string; busy?: boolean; /** Where the live page lies. */ place?: Ref<HTMLDivElement>; under: ReactNode;
  back?: () => void; forward?: () => void; reload?: () => void; loading?: boolean; base: string | null; at: string; onGo: (path: string) => void; out: { label: string; onClick?: () => void };
  shows: string; choices: MenuItem[]; publishing?: AppView["publishing"]; runs?: ReactNode; foot?: ReactNode;
}) {
  const words = full ? "Exit full screen" : "Open full screen";
  return (
    <section aria-label="Preview" className={cn("flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground", full && "fixed inset-0 z-40")}
      onKeyDown={(e: KeyboardEvent) => { if (full && e.key === "Escape" && !e.defaultPrevented) onFull(false); }}>
      {/* Over the whole window it is the top row: it moves the window, and leaves room for its buttons. */}
      <header className={cn("drag flex shrink-0 items-center gap-0.5 pr-2", full ? "h-10 pl-[76px] in-data-full:pl-2" : "h-9 bg-shell-frame pl-2")}>
        <IconButton label="Back" disabled={!back} onClick={back}><ArrowLeft size={14} /></IconButton>
        <IconButton label="Forward" disabled={!forward} onClick={forward}><ArrowRight size={14} /></IconButton>
        <IconButton label="Reload" disabled={!reload} onClick={reload}>{loading ? <Loader size={14} className="animate-spin" /> : <Refresh size={14} />}</IconButton>
        <Address base={base} at={at} onGo={onGo} />
        <IconButton label={out.label} disabled={!out.onClick} onClick={out.onClick}><ArrowUpRight size={14} /></IconButton>
        <IconButton label={words} onClick={() => onFull(!full)}>{full ? <Minimize size={14} /> : <Maximize size={14} />}</IconButton>
        {!full && <button type="button" aria-label="Hide the side panel" title="Hide the side panel" onClick={onHide} className={frameButton}><PanelRight size={16} /></button>}
      </header>
      <div ref={place} role="group" aria-label={title || "Preview"} aria-busy={busy || undefined} className={cn(frameClass, !full && "mt-2")}>
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-hidden px-5 text-center text-muted-foreground">{under}</div>
      </div>
      <footer className="@container shrink-0"><div className="flex min-h-9 shrink-0 items-center gap-2 px-3.5 py-1 text-2xs">
        <Menu label={`Shown: ${shows}`} items={choices} className="-ml-1.5 flex h-[22px] shrink-0 items-center gap-1 rounded-md px-1.5 hover:bg-tint/10 aria-expanded:bg-tint/10"
          trigger={<>{shows}<ChevronUp size={11} className="text-muted-foreground" /></>} />
        {runs}
        <p role="status" className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          {publishing && <><Loader size={12} className="shrink-0 animate-spin text-agent-working" /><span className="truncate">{STEPS[publishing.step]} version {publishing.version}</span></>}
        </p>
        {foot}
      </div></footer>
    </section>
  );
}

/** What stands in the frame while the first version is built. */
export const BuildingApp = ({ builder }: { builder: AppView["builder"] }) => <><Portrait face={builder.face} avatar={builder.avatar} at="laptop" size={160} /><p>Building your app</p></>;

/** Where the preview is. Only the page can be typed: the app's own address is not the person's to change. */
function Address({ base, at, onGo }: { base: string | null; at: string; onGo: (path: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null), box = useRef<HTMLInputElement>(null), typing = draft !== null;
  const host = base?.replace(/^https?:\/\//, "").replace(/^127\.0\.0\.1(?=[:/]|$)/, "localhost").replace(/\/$/, "") ?? "", path = URL.canParse(at) ? at.slice(new URL(at).origin.length) : "/";
  useLayoutEffect(() => { if (typing) box.current?.select(); }, [typing]);
  return (
    <form noValidate className="mx-1 flex min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); if (draft !== null) onGo(`/${draft.trim().replace(/^[/\\]+/, "")}`); box.current?.blur(); }}>
      <label className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-transparent bg-tint/8 px-2 text-xs transition-colors focus-within:border-ring">
        <Globe size={12} className="shrink-0 text-muted-foreground" />
        <input ref={box} value={draft ?? (host && path !== "/" ? host + path : host)} title={at || base || undefined} aria-label="Page of the preview" placeholder="Preview" disabled={!at} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
          className="plain-focus h-full min-w-0 flex-1 bg-transparent text-ellipsis" onFocus={() => setDraft(path)} onBlur={() => setDraft(null)} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.blur(); } }} />
      </label>
    </form>
  );
}
