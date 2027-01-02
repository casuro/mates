// The layout of a chat is ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/native-chat. See THIRD_PARTY_NOTICES.md.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Check, ChevronDown, CircleAlert, Clock, Copy, Loader, Reply as ReplyIcon, StillRoutine } from "./icons";
import { isOffline, useCan } from "./cloud";
import { useScene } from "./first/scene";
import { Button } from "./kit";
import { AGENTS, attempt, clock, cn, complain, firstLine, isToday, when } from "./lib";
import { AppCard } from "./apps/AppCard";
import { JobCard } from "./JobCard";
import { NeedCard } from "./NeedsCard";
import { useInView } from "./notifications/in-view";
import { open, openSettings, showPanel, useAppState, useMate, useSettings } from "./panes";
import { BELOW, COLUMN, GUTTER, Prompt } from "./Prompt";
import { Prose } from "./Prose";
import { replyTo, reveal, type Sought } from "./replies";
import { hush, ReadOut, useReading } from "./speech";
import { SharePrepared } from "./ShareMate";
import { Doing, Steps, Worked, type Talker } from "./Steps";
import type { Item, Mate, Need, State } from "./types";

export const STARTERS = ["What can you help me with?", "Remember how I like things done", "Set up something you do every morning"];
/** One mate's chat, filling its pane. `active` when that pane is the one in front. It is mounted only while its tab shows. */
export function Chat({ mateId, active }: { mateId: string; active: boolean }) {
  const state = useAppState(), { needs, agents } = state, mate = useMate(mateId), offline = !!mate && isOffline(mate, state);
  return mate ? <Open mate={offline && mate.status !== "idle" ? { ...mate, status: "idle" } : mate} needs={offline ? NOTHING : needs.filter((n) => n.mateId === mate.id)} agents={agents} active={active} offline={offline} /> : null;
}

const readChat = (id: string) => window.api.chat(id), readQuietly = (id: string) => readChat(id).catch((): Item[] => []);

const NO_ITEMS: Item[] = [], nothingOlder = async () => false;
/** What was said in one chat, kept up to date. null: still being read. `read` is a function that stays the same: another one reads it again. */
export function useItems(id: string, read: (id: string) => Promise<Item[]>) {
  const [items, setItems] = useState<Item[] | null>(null), scene = useScene(), still = !!scene;
  useEffect(() => {
    if (still) return;
    let gone = false, loaded = false;
    let early: Item[] = []; // what arrives while the rest is being read
    const put = (list: Item[], item: Item) => [...list.filter((x) => x.id !== item.id), item].sort((a, b) => a.at - b.at);
    const off = [
      window.api.onItem((of, item) => { if (of !== id) return; if (!loaded) early.push(item); else setItems((l) => put(l ?? [], item)); }),
      window.api.onCleared((of) => { if (of === id) { early = []; setItems([]); } }),
    ];
    read(id).then((list) => { if (gone) return; loaded = true; setItems(early.reduce(put, list)); }, (e) => { complain(e); if (!gone) { loaded = true; setItems(early); } });
    return () => { gone = true; off.forEach((f) => f()); };
  }, [id, read, still]);
  return scene ? scene.items ?? NO_ITEMS : items;
}

function Open({ mate, needs, agents, active, offline }: { mate: Mate; needs: Need[]; agents: State["agents"]; active: boolean; offline: boolean }) {
  const items = useItems(mate.id, mate.problem ? readQuietly : readChat);

  // Seen once it is on screen in front of someone.
  const { shown: behind } = useSettings(), still = !!useScene();
  useInView(mate.id, !behind && !still);
  useEffect(() => {
    if (!mate.unread || behind || still) return;
    const see = () => { if (document.hasFocus()) void window.api.seen(mate.id).catch(() => {}); };
    see();
    window.addEventListener("focus", see);
    return () => window.removeEventListener("focus", see);
  }, [mate.unread, mate.id, behind, still]);

  const status = useCan(mate.id).agents ? agents?.[mate.agent] : undefined;
  const chat = "@container flex min-h-0 min-w-0 flex-1 flex-col text-[13px] leading-5 text-chat-foreground";
  // One that could not be opened has nobody to write to.
  if (mate.problem) return (
    <div data-chat className={chat}>
      {!!items?.length && <Transcript mate={mate} items={items} />}
      <div className={cn(GUTTER, !items?.length && "my-auto", "py-3")}><p role="alert" className={cn(COLUMN, "flex items-start gap-2")}><CircleAlert size={16} className="mt-0.5 shrink-0" /><span data-selectable className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{mate.problem}</span></p></div>
    </div>
  );
  return (
    <div data-chat className={chat}>
      <Transcript mate={mate} items={items} needs={needs} older={still ? nothingOlder : undefined} replies={!offline} empty={offline ? <span /> : undefined} onBrowser={() => showPanel("computer", mate.id)} />
      {status && !status.ok && (
        <div className={cn(BELOW, GUTTER)}>
          <div role="status" className={cn(COLUMN, "mb-2 flex items-center gap-2 pl-3")}>
            <CircleAlert size={16} className="shrink-0" /><span className="min-w-0 flex-1">{status.reason || `${AGENTS[mate.agent].program} is not ready.`}</span>
            <Button kind="quiet" small onClick={() => openSettings("plans")}>Fix it</Button>
          </div>
        </div>
      )}
      <Prompt mate={mate} active={active} />
    </div>
  );
}

// ---- The conversation

/** What a person asked, and everything that came of it, in order: a run of steps, or one other thing. `jobs`: the tasks it gave to outside agents. `apps`: the ones it worked on. `time` when it began well after what was before. */
type Turn = { id: string; time: number | null; asked?: Item; parts: (Item | Item[])[]; jobs: Item[]; apps: string[]; /** It made its copy to share ready. */ share?: true; worked: number };

function turnsOf(items: Item[]): Turn[] {
  const out: Turn[] = [];
  let before = 0;
  for (const item of items) {
    let turn = out[out.length - 1];
    const later = item.at - before > 3_600_000 || new Date(item.at).toDateString() !== new Date(before).toDateString();
    if (!turn || item.kind === "user" || later) out.push((turn = { id: item.id, time: later ? item.at : null, parts: [], jobs: [], apps: [], worked: 0 }));
    // Time spent waiting for an answer, which leaves a note or a task that was sent, is not work.
    else if (item.kind !== "note" && item.kind !== "job") turn.worked += item.at - before;
    const last = turn.parts.at(-1);
    if (item.app && !turn.apps.includes(item.app)) turn.apps.push(item.app);
    if (item.share) turn.share = true;
    if (item.kind === "user") turn.asked = item;
    else if (item.kind === "job") turn.jobs.push(item);
    else if (item.share && item.kind === "step") { /* under the reply, with its button */ }
    else if (item.kind !== "step") turn.parts.push(item);
    else if (Array.isArray(last)) last.push(item);
    else turn.parts.push([item]);
    before = item.at;
  }
  return out;
}

/** The items that begin a run of what was said on another Mac. */
const runsIn = (items: Item[]) => new Set(items.filter((i, at) => i.on && i.on !== items[at - 1]?.on).map((i) => i.id));

/** Where each chat was left: a height, or nothing when it was at its end. */
const left = new Map<string, number>();

const NOTHING: Need[] = [];
/** A conversation, in an element with `data-chat`. `older` reads what was said before; `empty` stands where nothing was said yet. */
export function Transcript({ mate, items, needs = NOTHING, replies = false, onBrowser, older: earlier = window.api.older, empty: start = <Welcome id={mate.id} /> }: { mate: Talker; items: Item[] | null; needs?: Need[]; /** One of its messages can be picked to be answered. */ replies?: boolean; onBrowser?: () => void; older?: (id: string) => Promise<boolean>; empty?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), stuck = useRef(!left.has(mate.id));
  const asks = useRef<HTMLDivElement>(null), queue = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const look = useCallback(() => { const el = box.current!, near = el.scrollHeight - el.scrollTop - el.clientHeight < 32; setAway(!near); return near; }, []);
  const down = useCallback((smooth = false) => { const el = box.current!; stuck.current = true; left.delete(mate.id); el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "instant" }); }, [mate.id]);
  const loaded = items !== null;
  // At the bottom it stays there as things grow; scrolled up, it is left where the person is reading.
  useLayoutEffect(() => {
    if (!loaded) return;
    // Nothing where scroll bars lie over the page; the prompt keeps the same room.
    const bar = () => { const el = box.current!; el.closest<HTMLElement>("[data-chat]")!.style.setProperty("--bar", `${Math.min(16, (el.offsetWidth - el.clientWidth) / 2)}px`); };
    bar();
    if (stuck.current) down(); else box.current!.scrollTop = left.get(mate.id) ?? 0;
    const seen = new ResizeObserver(() => { bar(); if (stuck.current) down(); else look(); });
    seen.observe(inner.current!); seen.observe(box.current!);
    return () => seen.disconnect();
  }, [loaded, down, look, mate.id]);
  // Near its top, what was said before is read; it comes in above without moving what is being read (`kept`: where that was, and how tall all of it).
  const more = useRef(true), reading = useRef(false), kept = useRef({ top: 0, tall: 0 }), first = items?.[0]?.id, was = useRef(first);
  const older = useCallback(() => {
    const el = box.current!;
    if (!earlier || !more.current || reading.current || el.scrollTop > 400) return;
    reading.current = true;
    earlier(mate.id).then((is) => { more.current = is; }, () => {}).finally(() => { reading.current = false; });
  }, [mate.id, earlier]);
  useLayoutEffect(() => {
    const el = box.current!;
    if (was.current && first && first !== was.current && !stuck.current) el.scrollTop = kept.current.top + el.scrollHeight - kept.current.tall;
    was.current = first;
    kept.current = { top: el.scrollTop, tall: el.scrollHeight };
  }, [items, first]);
  useEffect(() => { if (loaded && items.length) older(); }, [loaded, items?.length, older]);
  const scrolled = () => { if (!loaded) return; kept.current = { top: box.current!.scrollTop, tall: box.current!.scrollHeight }; older(); stuck.current = look(); if (stuck.current) left.delete(mate.id); else left.set(mate.id, box.current!.scrollTop); };
  // What this person just sent is always shown.
  const mine = items?.filter((i) => i.kind === "user" && !i.routine && !i.event && !i.on).at(-1)?.id, before = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded) return;
    if (before.current !== null && mine && mine !== before.current) down();
    before.current = mine ?? "";
  }, [mine, loaded, down]);

  // Someone wants to see a message that was answered. One from long ago is read in first; a cloud mate's reply names it only then.
  const now = useRef(items);
  useEffect(() => { now.current = items; }, [items]);
  useEffect(() => {
    const chat = box.current!.closest("[data-chat]")!;
    let gone = false;
    const seek = async (e: Event) => {
      const { id, by } = (e as CustomEvent<Sought>).detail;
      const find = () => { const it = id || now.current?.find((i) => i.id === by)?.reply?.id; return it ? box.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(it)}"]`) : null; };
      stuck.current = false;
      for (let more = true; !gone && !find() && more;) {
        try { more = !!earlier && await earlier(mate.id); } catch (e) { if (!gone) { stuck.current = look(); complain(e); } return; }
        await new Promise((r) => setTimeout(r, 50)); // what was read is drawn
      }
      const to = find();
      if (gone) return;
      if (!to) { stuck.current = look(); complain(new Error("That message is not in this chat any more.")); return; }
      to.scrollIntoView({ block: "center", behavior: "smooth" });
      to.animate?.([{ backgroundColor: "color-mix(in srgb, var(--tint) 16%, transparent)" }, { backgroundColor: "transparent" }], { duration: 1600, easing: "ease-in" });
    };
    chat.addEventListener("reveal", seek);
    return () => { gone = true; chat.removeEventListener("reveal", seek); };
  }, [mate.id, earlier, look]);
  // Cleared, there is nothing left to answer.
  const cleared = loaded && items.length === 0;
  useEffect(() => { if (cleared) replyTo(mate.id, null); }, [cleared, mate.id]);

  const { turns, queued, runs } = useMemo(() => ({ runs: runsIn(items ?? []), turns: turnsOf((items ?? []).filter((i) => !i.queued)), queued: (items ?? []).filter((i) => i.queued) }), [items]);
  const shared = turns.map((t) => !!t.share).lastIndexOf(true);
  const empty = loaded && items.length === 0 && needs.length === 0;
  const pill = "appear flex h-[26px] items-center gap-2 rounded-full border border-chat-composer-border bg-popover px-3 text-xs text-chat-foreground transition-colors hover:text-foreground";
  // What waits is only pointed to while none of it can be seen. A sliver at the edge does not count.
  const asking = needs.length > 0, lined = queued.length > 0, [hidden, setHidden] = useState({ asks: false, queue: false });
  useEffect(() => {
    const seen = new IntersectionObserver((all) => { for (const e of all) setHidden((h) => ({ ...h, [e.target === asks.current ? "asks" : "queue"]: !e.isIntersecting })); }, { root: box.current, rootMargin: "-24px 0px" });
    for (const el of [asks.current, queue.current]) if (el) seen.observe(el);
    return () => { seen.disconnect(); setHidden({ asks: false, queue: false }); };
  }, [asking, lined, loaded]);
  const asksAway = asking && hidden.asks, queueAway = lined && hidden.queue;
  const toWaiting = () => {
    const to = (asksAway ? asks : queue).current;
    to?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (asksAway) (to?.querySelector<HTMLElement>("textarea") ?? to?.querySelector<HTMLElement>("section"))?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="relative min-h-0 flex-1">
        <div ref={box} tabIndex={-1} className="plain-focus h-full overflow-y-auto [mask-image:linear-gradient(transparent,black_14px,black_calc(100%-12px),transparent)] [scrollbar-gutter:stable_both-edges]" onScroll={scrolled}>
          <div ref={inner} className={cn(GUTTER, "flex min-h-full flex-col pt-4 pb-3")}>
            <div className={cn(COLUMN, "flex flex-1 flex-col", empty && "justify-end")}>
              {empty ? start : (
                <div className="flex flex-col gap-5" role="log" aria-label={`Chat with ${mate.name}`}>
                  {turns.map((t, i) => <TurnView key={t.id} turn={t} mate={mate} last={i === turns.length - 1} shares={i === shared} replies={replies} runs={runs} />)}
                  {needs.length > 0 && <div ref={asks} className="scroll-my-8 space-y-2">{needs.map((n) => <NeedCard key={n.id} need={n} mate={mate} onBrowser={onBrowser} />)}</div>}
                  {queued.length > 0 && <div ref={queue} className="scroll-my-8 space-y-2">{queued.map((q) => <Message key={q.id} item={q} who={mate.name} />)}</div>}
                </div>
              )}
            </div>
          </div>
        </div>
        {away && !needs.length && !queued.length && <button type="button" onClick={() => down(true)} className={cn(pill, "absolute inset-x-0 bottom-1 mx-auto w-fit")}><ArrowDown size={12} />Latest</button>}
      </div>
      {(asksAway || queueAway) && (
        <div className="flex shrink-0 justify-center pb-3">
          <button type="button" onClick={toWaiting} className={pill}>
            {asksAway && <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-casuro-orange" />{needs.length} waiting</span>}
            {queueAway && <span className="flex items-center gap-1.5"><Clock size={12} />{queued.length} queued</span>}
            <ChevronDown size={11} className="text-chat-foreground-faint" />
          </button>
        </div>
      )}
    </>
  );
}

/** The last turn shows its steps, the ones before it fold them away. */
function TurnView({ turn: t, mate, last, shares, replies, runs }: { turn: Turn; mate: Talker; last: boolean; /** The newest copy to share was made ready here. */ shares: boolean; replies: boolean; runs: Set<string> }) {
  const [picked, setPicked] = useState<boolean | null>(null), open = picked ?? last;
  const live = last && mate.status !== "idle", steps = t.parts.some(Array.isArray);
  const reply = t.parts.filter((p): p is Item => !Array.isArray(p) && p.kind === "mate").at(-1);
  // Tasks and apps stand under the reply, wherever in the turn they were sent, and its buttons come below them.
  const jobs = t.jobs.length ? t.jobs : undefined, apps = t.apps.length ? t.apps : undefined;
  return (
    <div className="flex flex-col gap-2.5">
      {t.time && <p className="pb-0.5 text-center text-xs leading-4 text-chat-foreground-faint tabular-nums">{isToday(t.time) ? clock(t.time) : when(t.time)}</p>}
      {t.asked && !t.asked.event && <div className="pb-1.5 last:pb-0"><Message item={t.asked} who={mate.name} first={runs.has(t.asked.id)} chat={replies ? mate.id : undefined} /></div>}
      {(live || steps || (t.asked && reply)) && <Worked mate={mate} worked={t.worked} live={live} open={open} onToggle={steps ? () => setPicked(!open) : undefined} />}
      {t.parts.map((p) => Array.isArray(p) ? open && <Steps key={p[0].id} items={p} /> : <Message key={p.id} item={p} jobs={p === reply ? jobs : undefined} apps={p === reply ? apps : undefined} who={mate.name} first={runs.has(p.id)} chat={replies ? mate.id : undefined} actions={p === reply ? (last ? "shown" : "hover") : undefined} />)}
      {!reply && (jobs || apps) && <Cards jobs={jobs} apps={apps} />}
      {t.share && <SharePrepared mate={mate} open={shares} />}
      {live && mate.status === "working" && <Doing mate={mate} said={t.parts.flat().at(-1)?.text} />}
    </div>
  );
}

function Welcome({ id }: { id: string }) {
  const template = useMate(id)?.template;
  const [starters, setStarters] = useState<string[]>([]);
  useEffect(() => {
    window.api.templates().then((all) => setStarters(all.find((t) => t.id === template)?.starters ?? STARTERS), () => setStarters(STARTERS));
  }, [template]);
  return (
    <div className="-mx-1.5">
      {starters.map((s) => <button key={s} type="button" onClick={() => { hush(); void attempt(window.api.send(id, s)); }} className="flex min-h-7 max-w-full items-center rounded-md px-2 py-1 text-left text-chat-foreground-faint transition-colors hover:bg-tint/6 hover:text-chat-foreground">{s}</button>)}
    </div>
  );
}

const Cards = ({ jobs, apps, className }: { jobs?: Item[]; apps?: string[]; className?: string }) => <div className={cn("space-y-2.5 empty:hidden", className)}>{jobs?.map((i) => i.job && <JobCard key={i.id} job={i.job} />)}{apps?.map((id) => <AppCard key={id} id={id} />)}</div>;

const Message = memo(function Message({ item, jobs, apps, who, first, chat, actions }: { item: Item; /** The tasks it gave out. */ jobs?: Item[]; /** The apps it worked on. */ apps?: string[]; /** The mate. */ who: string; /** It begins what was said on another Mac. */ first?: boolean; /** Whose box a reply is written in; missing, there are none. */ chat?: string; /** Its copy button and time: always there, or while pointed at. */ actions?: "shown" | "hover" }) {
  const from = first && <p className="mb-1.5 truncate text-xs leading-4 text-chat-foreground-faint">On {item.on}</p>;
  if (item.kind === "note") return <p data-selectable className="text-chat-foreground-faint [overflow-wrap:anywhere] whitespace-pre-wrap">{item.text}</p>;
  if (item.kind === "error") return (
    <p role="alert" className="flex items-start gap-2 text-destructive"><CircleAlert size={16} className="mt-0.5 shrink-0" /><span data-selectable className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{item.text}</span></p>
  );
  if (item.kind === "user" && item.routine) return <p title={item.text} className="flex min-h-7 items-center gap-2"><StillRoutine size={15} className="shrink-0 text-chat-foreground-faint" /><span className="min-w-0 truncate font-medium">{item.routine}</span></p>;
  if (item.kind === "user") return (
    <div data-item={item.id} className="rounded-xl">
    {from && <div className="text-right">{from}</div>}
    {item.reply && (
      <button type="button" title="Show the message" onClick={(e) => reveal(e.currentTarget, { id: item.reply!.id, by: item.id })} className="mb-1 ml-auto flex max-w-[80%] min-w-0 items-center gap-1 rounded-sm text-xs leading-4 text-chat-foreground-faint transition-colors hover:text-chat-foreground">
        <ReplyIcon size={12} /><span className="shrink-0">Replied to {item.reply.kind === "user" ? "your message" : who}</span><span aria-hidden>·</span><span className="min-w-0 truncate">{firstLine(item.reply.text)}</span>
      </button>
    )}
    <div className="group/message flex items-center justify-end gap-1.5">
      {!item.queued && !item.sending && <Actions item={item} who={who} chat={chat} hidden aside />}
      <div data-selectable className={cn("max-w-[80%] min-w-0 rounded-xl border border-chat-user-border bg-chat-user-surface px-3.5 py-2.5 [overflow-wrap:anywhere] whitespace-pre-wrap", item.queued || item.sending ? "text-chat-foreground-faint" : "text-chat-foreground-strong")}>{item.text}</div>
    </div>
    {item.sending && <p role="status" className="mt-1 text-right text-xs leading-4 text-chat-foreground-faint">Sending</p>}
    </div>
  );
  return (
    <div data-item={item.id} className="group/message rounded-md">
      {from}
      <Prose text={item.text} />
      {(jobs || apps) && <Cards jobs={jobs} apps={apps} className="mt-2.5" />}
      {actions && <Actions item={item} who={who} chat={chat} hidden={actions === "hover"} />}
    </div>
  );
});

/** Showing it moves nothing: a hidden one lies in the gap before the next turn. `aside` is beside a bubble, where the time shows if there is room for it. */
function Actions({ item, who, chat, hidden, aside }: { item: Item; who: string; chat?: string; hidden: boolean; aside?: boolean }) {
  const [done, setDone] = useState(false), reading = useReading(item.id);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  return (
    <div className={cn("flex h-5 shrink-0 items-center gap-1", aside ? "flex-row-reverse" : hidden ? "mt-1.5 -mb-[26px] -ml-[5px]" : "mt-1.5 -ml-[5px]", hidden && !reading && "opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100")}>
      <button type="button" aria-label={done ? "Copied" : "Copy"} title={done ? "Copied" : "Copy"} onClick={() => void navigator.clipboard.writeText(item.text).then(() => setDone(true), complain)}
        className="flex size-6 items-center justify-center rounded-md text-chat-hint transition-colors hover:bg-tint/8 hover:text-chat-foreground">{done ? <Check size={14} /> : <Copy size={14} />}</button>
      {chat && <button type="button" aria-label="Reply" title="Reply" onClick={() => replyTo(chat, { id: item.id, kind: item.kind as "user" | "mate", text: item.text, who })}
        className="flex size-6 items-center justify-center rounded-md text-chat-hint transition-colors hover:bg-tint/8 hover:text-chat-foreground"><ReplyIcon size={14} /></button>}
      {item.kind === "mate" && <ReadOut item={item.id} text={item.text} />}
      <span className={cn("text-xs leading-4 text-chat-foreground-faint tabular-nums", aside && "hidden @md:inline")}>{clock(item.at)}</span>
    </div>
  );
}
