import { useEffect, useRef, useState, type ReactNode } from "react";
import { MarkedFace, Avatar } from "./Avatar";
import { isBare, isEnded, isOffline, isWhole } from "./cloud";
import { ChevronDown, Plus } from "./icons";
import { Menu } from "./kit";
import { ago, attempt, cn, firstLine, lineOf, remember, useLastWords, useNow } from "./lib";
import { ask, open, useAppState } from "./panes";
import { Setup } from "./Plan";
import { Composer, HOME, hover, Prompt, useDraft, wasWriting, write, writeFrom } from "./Prompt";
import type { Mate, State, Template } from "./types";

const MOST = 4;
/** Who is written to from here. It stays while something is written, or a mate that says something meanwhile would get another's words, also after a restart. */
let picked: string | null = wasWriting() ? remember.get("home-to") : null;
let ready: Template[] = [];

const chip = cn("flex h-7 min-w-0 shrink items-center gap-1.5 rounded-md px-1.5 font-medium text-chat-foreground", hover);
const card = "flex min-w-0 flex-col gap-1.5 rounded-lg bg-casuro-muted p-2.5 text-left outline-none transition-colors hover:bg-casuro-muted-strong focus-visible:ring-[3px] focus-visible:ring-ring/50";

function greeting({ cloud }: State, at: number) {
  const hour = new Date(at).getHours(), name = cloud.account?.name.trim().split(/\s+/)[0];
  const hello = `Good ${hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening"}`;
  return name ? `${hello}, ${name}` : hello;
}
/** Its sign-in has ended: it can only be looked at. */
const isStill = (m: Mate, state: State) => m.home === "cloud" && isEnded(state);
/** It could take a message now. */
const answers = (m: Mate, state: State) => !m.problem && (m.home === "cloud" ? state.cloud.link === "ready" : state.agents?.[m.agent].ok !== false);

/** What stands in a pane without a tab: a box to ask a mate from, and the last few mates. With no mate yet, what makes the first one. */
export function Home({ active }: { active: boolean }) {
  const state = useAppState(), { mates, needs } = state, now = useNow(30_000), bare = isBare(state);
  const last = useLastWords(mates.map((m) => m.id)), read = mates.every((m) => m.id in last), [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 800); return () => clearTimeout(t); }, []); // one out of reach is not waited for
  const used = (m: Mate) => Math.max(m.status === "idle" ? 0 : m.since ?? 0, last[m.id]?.at ?? 0) || m.createdAt;
  const recent = read || late ? [...mates].sort((a, b) => used(b) - used(a)) : [], waits = (m: Mate) => !isOffline(m, state) && (m.status === "waiting" || needs.some((n) => n.mateId === m.id));
  const cards = [...recent.filter(waits), ...recent.filter((m) => !waits(m))].slice(0, MOST);

  const [, setPicked] = useState(picked), able = recent.filter((m) => !m.problem && !isStill(m, state)), nobody = mates.every((m) => isStill(m, state));
  const mate = able.find((m) => m.id === picked) ?? able.find((m) => answers(m, state)) ?? able[0], mateId = mate?.id;
  useEffect(() => { if (mateId) { picked = mateId; remember.set("home-to", mateId); } writeFrom(mateId); }, [mateId]);
  const draft = useDraft(HOME), empty = useRef(true), here = useRef(true);
  useEffect(() => { empty.current = !draft; }, [draft]);
  useEffect(() => { here.current = true; return () => { here.current = false; if (empty.current) picked = null; }; }, []);

  const setup = useRef<HTMLDivElement>(null);
  /** What is written goes with it, to be the first message; it stays here until then. */
  const make = (words: string, template?: string) => {
    write(HOME, words);
    ask({ what: "new", words: words.trim() || undefined, template });
    if (bare) setup.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus(); // the window opens once there is something to run on
  };
  const send = async (to: string, words: string) => { await window.api.send(to, words); picked = null; if (here.current) open({ mateId: to }); };

  let below: ReactNode = null;
  if (bare) below = <div ref={setup}><Setup state={state} /></div>;
  else if (mates.length) below = cards.length > 0 && (
    <Cards title="Recent">{cards.map((one) => { const offline = isOffline(one, state), m = offline ? { ...one, status: "idle" as const } : one, { line, time } = offline ? { line: "Offline", time: "" } : lineOf(m, last[m.id], now); return (
      <button key={m.id} type="button" aria-label={`Open ${m.name}`} onClick={() => open({ mateId: m.id })} className={cn(card, "h-[68px]")}>
        <span className="flex w-full min-w-0 items-center gap-2">
          <MarkedFace mate={m} size={24} offline={offline} />
          <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground", m.unread && "font-medium")}>{m.name}</span>
          <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">{time}</span>
        </span>
        <span className={cn("w-full truncate text-xs leading-4", m.unread && !offline ? "text-foreground" : "text-muted-foreground")}>{line}</span>
      </button>
    ); })}</Cards>
  );
  else if (isWhole(state, "cloud") || isEnded(state)) below = <ReadyMade onPick={(id) => make(draft, id)} />;

  return (
    <div data-home data-chat className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-4 py-6 text-[13px] leading-5 text-chat-foreground">
      <div className="m-auto w-full max-w-[640px]">
        <h1 className="mb-4 truncate text-center text-xl leading-[26px] font-medium tracking-[-0.018em] text-foreground">{greeting(state, now)}</h1>
        {mate ? <Prompt mate={mate} active={active} home={{
          send: (words) => send(mate.id, words),
          chooser: <Menu label={`Mate: ${mate.name}`} covering={false} className={chip} trigger={<><Avatar face={mate.face} avatar={mate.avatar} size={18} /><span className="max-w-32 truncate">{mate.name}</span><ChevronDown size={11} className="shrink-0 text-chat-foreground-faint" /></>} items={[
            ...able.map((m) => ({ label: m.name, icon: <Avatar face={m.face} avatar={m.avatar} size={16} />, checked: m.id === mate.id, onPick: () => { picked = m.id; setPicked(m.id); } })),
            "line", { label: "New mate", icon: <Plus size={16} />, onPick: () => make(draft) },
          ]} />,
        }} /> : <Composer id={HOME} name="" hint={!nobody ? "" : "What do you need done?"} busy={false} turn={null} active={active} plain send={async (words) => make(words)} stop={async () => {}}
          left={!bare && nobody ? <button type="button" onClick={() => make(draft)} className={chip}><Plus size={16} />New mate</button> : undefined} />}
        <div className="mt-6 min-h-[92px]">{below}</div>
      </div>
    </div>
  );
}

function Cards({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 px-0.5 text-xs leading-4 text-muted-foreground">{title}</h2>
      <div className="grid grid-cols-4 gap-2 @max-[540px]:grid-cols-2">{children}</div>
    </section>
  );
}

/** The mates of the New mate window's Template menu. */
function ReadyMade({ onPick }: { onPick: (id: string) => void }) {
  const [all, setAll] = useState(ready);
  useEffect(() => { void attempt(window.api.templates().then((list) => { ready = list; setAll(list); })); }, []);
  return all.length > 0 && (
    <Cards title="Templates">{all.slice(0, MOST).map((t) => (
      <button key={t.id} type="button" aria-label={`Make ${t.name}`} onClick={() => onPick(t.id)} className={cn(card, "h-[84px]")}>
        <span className="flex w-full min-w-0 items-center gap-2"><Avatar face={t.face} size={24} /><span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground">{t.name}</span></span>
        <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">{firstLine(t.job)}</span>
      </button>
    ))}</Cards>
  );
}
