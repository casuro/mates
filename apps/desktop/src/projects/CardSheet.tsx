import { useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChevronDown, Inbox, Trash, X } from "../icons";
import { areaClass, Button, Confirm, fieldButton, IconButton, Menu } from "../kit";
import { ago, attempt, cn, complain, elapsed, remember, useNow, when } from "../lib";
import type { BoardPeople, Card, Project } from "../types";
import { AssigneePicker } from "./AssigneePicker";
import { BOARD_LIMITS, type AssigneeInput } from "./board";
import { LaneMark, LANES } from "./lanes";
import { canStart } from "./order";
import { StatusBadge } from "./StatusBadge";
import { WhoMark } from "./WhoMark";

type Patch = { title?: string; notes?: string; assignee?: AssigneeInput | null };
/** A call that rejects, or answers false, did not work. */
type Answer = Promise<unknown> | void;
type Props = {
  card: Card; people: BoardPeople; /** Signed out: only to be looked at. */ still?: boolean; onClose: () => void; onUpdate: (patch: Patch) => Answer; /** Left out where only someone else may. Also the yes to a job that waits for this person's approval (`work.approvalId`). */ onStart?: () => Answer;
  /** On a card in the Inbox: the projects it can move to. */
  projects?: Project[]; onMove?: (projectId: string) => Answer;
  /** Left out where this person may not. */
  onRemove?: () => Answer; onOpenChat?: () => void;
};

async function worked(call: () => Answer): Promise<boolean> { try { return await call() !== false; } catch (e) { complain(e); return false; } }

/**
 * One text of a card. What is typed is this window's own until the server has it: a live change never replaces it, and it is kept in
 * the window's storage, so closing the sheet, a failed save or a restart loses nothing.
 */
function useText(id: string, name: "title" | "notes", served: string, still: boolean, save: (text: string) => Answer) {
  const key = `card:${id}:${name}`, [typed, setTyped] = useState(() => remember.get(key)), [failed, setFailed] = useState(typed !== null);
  /** Saved, and shown until the live card says it too. */
  const [saved, setSaved] = useState<{ text: string; was: string } | null>(null);
  const now = useRef(typed), base = useRef<string | null>(null), flight = useRef<{ text: string; done: Promise<boolean> } | null>(null), live = useRef({ served, still, save });
  live.current = { served, still, save };
  const forget = () => { now.current = null; base.current = null; remember.drop(key); setTyped(null); setFailed(false); };
  const type = (text: string) => { if (now.current === null) base.current = live.current.served; now.current = text; remember.set(key, text); setTyped(text); setFailed(false); };
  const commit = (): Promise<boolean> => {
    const raw = now.current;
    if (raw === null) return flight.current?.done ?? Promise.resolve(true);
    if (flight.current?.text === raw) return flight.current.done;
    const text = raw.trim(), { served: was } = live.current;
    if (text === was || text === base.current || (name === "title" && !text)) { forget(); return Promise.resolve(true); }
    if (live.current.still) return Promise.resolve(false);
    const done = worked(() => live.current.save(text)).then((ok) => {
      if (flight.current?.done === done) flight.current = null;
      if (now.current !== raw) return ok; // more was typed since: that is saved in its turn
      if (ok) { forget(); setSaved({ text, was }); } else setFailed(true);
      return ok;
    });
    flight.current = { text: raw, done };
    return done;
  };
  const last = useRef(commit);
  last.current = commit;
  useEffect(() => () => void last.current(), []);
  return { value: typed ?? (saved && saved.was === served ? saved.text : served), type, commit, failed, drop: forget };
}

/** One card, over the right of its board. */
export function CardSheet(props: Props) { return <Sheet key={props.card._id} {...props} />; }

function Sheet({ card, people, still = false, onClose, onUpdate, onStart, onRemove, onOpenChat, projects = [], onMove }: Props) {
  const box = useRef<HTMLElement>(null), [removing, setRemoving] = useState(false), [removed, setRemoved] = useState(false), [starting, setStarting] = useState(false), busy = useRef(false);
  const title = useText(card._id, "title", card.title, still || removed, (text) => onUpdate({ title: text })), notes = useText(card._id, "notes", card.notes ?? "", still || removed, (text) => onUpdate({ notes: text }));
  const { assignee, work } = card, start = still || !onStart ? null : work?.state === "waiting_ok" && work.approvalId ? "Send" : assignee && canStart(card) ? `${assignee.kind === "mate" ? "Start" : "Send"}${work ? " again" : ""}` : null;
  useEffect(() => {
    const el = box.current!, before = document.activeElement as HTMLElement | null;
    el.focus({ preventScroll: true });
    // Back to the card, unless something else was pressed meanwhile.
    return () => { if (el.contains(document.activeElement) || document.activeElement === document.body) before?.focus?.({ preventScroll: true }); };
  }, []);
  const close = useRef(onClose);
  close.current = onClose;
  // What had the keyboard may have gone, like a Start that was pressed.
  useEffect(() => {
    const shut = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && document.activeElement === document.body) close.current(); };
    document.addEventListener("keydown", shut);
    return () => document.removeEventListener("keydown", shut);
  }, []);
  /** With what was typed last, and once however often it is pressed. */
  const go = async () => {
    if (busy.current) return;
    busy.current = true; setStarting(true);
    const ready = await Promise.all([title.commit(), notes.commit()]);
    if (ready.every(Boolean)) await worked(onStart!);
    busy.current = false; setStarting(false);
  };
  /** With what was typed last. The sheet stays when it is refused. */
  const move = async (projectId: string) => {
    if (busy.current) return;
    busy.current = true;
    const ready = await Promise.all([title.commit(), notes.commit()]);
    if (ready.every(Boolean) && await worked(() => onMove!(projectId))) onClose();
    busy.current = false;
  };
  const remove = async () => {
    setRemoved(true); // the board may take the sheet away before this goes on, and nothing is saved to a card that is gone
    if (await worked(onRemove!)) { title.drop(); notes.drop(); onClose(); } else { setRemoved(false); setRemoving(false); }
  };
  return (
    <aside ref={box} tabIndex={-1} aria-label={card.title}
      // Escape leaves the field, then the sheet.
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || (e.target as Element).closest("dialog")) return;
        e.preventDefault(); e.stopPropagation();
        if (e.target instanceof HTMLTextAreaElement) box.current!.focus({ preventScroll: true }); else onClose();
      }}
      className="plain-focus appear absolute inset-y-0 right-0 z-20 flex w-[360px] max-w-full flex-col overflow-hidden border-l border-line bg-popover text-casuro-dark shadow-floating [--quiet:var(--quiet-strong)] [--surface:var(--popover)]">
      <header className="flex h-11 shrink-0 items-center gap-0.5 pr-2.5 pl-4">
        <LaneMark column={card.column} /><span className="mr-auto pl-1.5 text-xs text-muted-foreground">{LANES[card.column].name}</span>
        {onRemove && !still && <IconButton label="Remove" onClick={() => setRemoving(true)}><Trash size={14} /></IconButton>}
        <IconButton label="Close" onClick={onClose}><X size={16} /></IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-0.5 pb-4">
        <div>
          <textarea aria-label="Title" rows={1} readOnly={still} value={title.value} maxLength={BOARD_LIMITS.TITLE_MAX} onChange={(e) => title.type(e.target.value.replace(/\n/g, " "))} onBlur={() => void title.commit()}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }}
            className="-mx-1.5 block field-sizing-content w-[calc(100%+12px)] resize-none rounded-md bg-transparent px-1.5 py-0.5 text-[17px] leading-6 font-medium tracking-[-0.01em] outline-none [overflow-wrap:anywhere] hover:bg-tint/5 focus-visible:bg-transparent focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          {title.failed && !still && <Unsaved onSave={title.commit} />}
        </div>
        <dl className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-y-1.5">
          {onMove && !still && projects.length > 0 && <>
            <dt className="text-xs text-muted-foreground">Project</dt>
            <dd className="min-w-0 [&>div>button]:w-full">
              <Menu label="Move to a project" as="field" align="left" className={cn(fieldButton, "h-7! px-2!")} items={projects.map((p) => ({ label: p.name, onPick: () => void move(p._id) }))}
                trigger={<><Inbox size={14} className="shrink-0 text-muted-foreground" /><span className="truncate">Inbox</span><ChevronDown size={12} className="shrink-0 text-muted-foreground" /></>} />
            </dd>
          </>}
          <dt className="text-xs text-muted-foreground">Created by</dt>
          <dd className="flex h-7 min-w-0 items-center gap-2 pl-[9px]"><WhoMark who={card.creator} size={16} /><span className="truncate">{card.creator.name}</span><Age at={card.createdAt} /></dd>
          <dt className="text-xs text-muted-foreground">Assigned to</dt>
          <dd className="flex min-w-0 items-center gap-2">
            {still ? <span className="flex h-7 min-w-0 items-center gap-2 pl-[9px]">{assignee && <WhoMark who={assignee} size={16} />}<span className="truncate">{assignee?.name ?? "Nobody"}</span></span>
              : <div className="min-w-0 flex-1 [&>div>button]:w-full"><AssigneePicker value={assignee} people={people} onChange={(who) => void worked(() => onUpdate({ assignee: who && { kind: who.kind, id: who.id } }))} /></div>}
            {start && <Button disabled={starting} onClick={() => void go()}>{start}</Button>}
          </dd>
        </dl>
        {work && <State card={{ ...card, work }} onOpenChat={work.chat && onOpenChat} />}
        {/* The notes of a job from someone else's chat are not sent: an empty field would say there are none. */}
        {(card.notes !== undefined || !work || work.chat) && <Part name="Notes">
          <textarea aria-label="Notes" rows={5} readOnly={still} value={notes.value} maxLength={BOARD_LIMITS.NOTES_MAX} onChange={(e) => notes.type(e.target.value)} onBlur={() => void notes.commit()}
            onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey) { e.preventDefault(); e.currentTarget.blur(); } }} className={cn(areaClass, "block field-sizing-content min-h-[118px] px-3! py-2! leading-5 [overflow-wrap:anywhere]")} />
          {notes.failed && !still && <Unsaved onSave={notes.commit} />}
        </Part>}
        {work?.result && (
          <Part name="Result">
            <div data-selectable className="prose text-[13px]! leading-5!"><Markdown remarkPlugins={plugins} components={parts}>{work.result}</Markdown></div>
          </Part>
        )}
      </div>
      {removing && <Confirm title={`Remove "${card.title}"?`} yes="Remove" onYes={remove} onClose={() => setRemoving(false)} />}
    </aside>
  );
}

const plugins = [remarkGfm];
const parts = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => <a href={href} onClick={(e) => { e.preventDefault(); if (href && /^(https?|mailto):/i.test(href)) void attempt(window.api.openLink(href)); }}>{children}</a>,
  img: () => null,
  table: ({ children }: { children?: ReactNode }) => <div className="table-box"><table>{children}</table></div>,
};

const Part = ({ name, children }: { name: string; children: ReactNode }) => <section aria-label={name}><h3 className="mb-1 text-xs leading-4 text-muted-foreground">{name}</h3>{children}</section>;
const Unsaved = ({ onSave }: { onSave: () => unknown }) => <p role="status" className="mt-1 flex items-center gap-1.5 text-xs text-destructive">Not saved<Button kind="quiet" small onClick={() => void onSave()}>Save</Button></p>;
function Age({ at }: { at: number }) { return <time dateTime={new Date(at).toISOString()} title={when(at)} className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground tabular-nums">{ago(at, useNow(60_000))}</time>; }

/** How far the mate or agent is, and what it says about it. */
function State({ card, onOpenChat }: { card: Card & { work: NonNullable<Card["work"]> }; onOpenChat?: () => void }) {
  const { work, needsYou } = card, { state, startedAt, endedAt } = work, going = state === "working", now = useNow(1000, going), needs = state === "needs_you";
  const time = startedAt === undefined ? null : going ? elapsed(now - startedAt) : endedAt !== undefined && (state === "done" || state === "failed") ? elapsed(endedAt - startedAt) : null;
  const words = needs ? work.question : state === "failed" ? work.reason : undefined;
  return (
    <Part name="Status">
      <div className="flex min-h-6 items-center gap-2">
        <span role="status" className="flex shrink-0"><StatusBadge card={card} /></span>{time && <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">{time}</span>}
        {onOpenChat && <Button kind={needs && needsYou ? "main" : "quiet"} small className="ml-auto" onClick={onOpenChat}>Open chat</Button>}
      </div>
      {words && <p data-selectable className="mt-1 leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-muted-foreground">{words}</p>}
    </Part>
  );
}
