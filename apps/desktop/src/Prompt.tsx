// Its place and measures are ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/native-chat/composer (its reply strip too), native-chat/usage/NativeChatContextUsageRing.tsx and its permission modes. See THIRD_PARTY_NOTICES.md.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUp, ArrowUpRight, Asleep, CalendarClock, Cloud, FilePen, Folder, Hand, Laptop, Monitor, Plus, Reply as ReplyIcon, Server, ShieldAlert, ShieldCheck, SquarePen, Stop, X, type Icon } from "./icons";
import { ServerMark, useSignIn } from "./Account";
import { takeStep } from "./BlockedButton";
import { CallBar, CallButton } from "./call/CallBar";
import { typedInCall } from "./call/store";
import { useScene } from "./first/scene";
import { cloudName, isCut, isEnded, isOffline, useCan } from "./cloud";
import { Button, Menu } from "./kit";
import { attempt, cn, complain, firstLine, remember } from "./lib";
import { ModelPicker } from "./ModelPicker";
import { showPanel, useAppState } from "./panes";
import { changeTo, hostReady, placeName, runsOf } from "./RunsOn";
import { openNotes } from "./panels/NotesDialog";
import { replyOf, replyTo, reveal, useReply, type Reply } from "./replies";
import { hush } from "./speech";
import type { Approval, Item, Link, Mate } from "./types";

/** The one column everything in a chat keeps to, and the 16 px beside it, less what a scroll bar takes (`--bar`, Chat.tsx). */
export const COLUMN = "mx-auto w-full max-w-[800px]", GUTTER = "px-[calc(16px_-_var(--bar,0px))]";
/** Around what stands below the chat: it keeps the same room for a scroll bar, so the two line up. */
export const BELOW = "shrink-0 overflow-y-hidden [scrollbar-gutter:stable_both-edges]";

/** The draft of the home screen (Home.tsx), which is nobody's yet. */
export const HOME = "home";
// What was being written to each mate. A chat goes when its tab is not in front; its draft does not, nor when the app is closed.
// One that is not in the list for now, signed out, keeps its own; removing a mate lets go of it (App.tsx).
const drafts = new Map<string, string>(), heard = new Set<() => void>(), keyOf = (id: string) => `draft:${id}`;
const draftOf = (id: string) => drafts.get(id) ?? "";
/** Those of last time, each with when it was last written, until the person changes it. `held`: not shown yet, its chat is still being read. */
const before = new Map<string, { at: number; text: string; held: boolean }>();
for (const key of remember.keys(keyOf(""))) {
  const [, at, text] = /^(\d{13}) ([\s\S]*)$/.exec(remember.get(key) ?? "") ?? [];
  if (text?.trim()) before.set(key.slice(keyOf("").length), { at: Number(at), text, held: true }); else remember.drop(key);
}
const keep = (id: string, text: string, at = Date.now()) => (text ? remember.set(keyOf(id), `${at} ${text}`) : remember.drop(keyOf(id)));
/**
 * Puts them back in their boxes, but not one that was sent: the app can die before the disk hears that the box was emptied, and may then have
 * only the beginning of the words. One whose chat takes long is shown meanwhile.
 */
export function restoreDrafts() {
  const chatOf = (id: string) => (id === HOME ? remember.get("home-to") : id);
  const show = (id: string) => {
    const was = before.get(id);
    if (!was?.held) return;
    was.held = false;
    const typed = draftOf(id);
    if (typed) write(id, `${was.text}\n${typed}`); else { drafts.set(id, was.text); heard.forEach((f) => f()); tellDrafts(); }
  };
  const look = (id: string, items: Item[]) => {
    const was = before.get(id);
    if (!was || !items.some((i) => i.kind === "user" && !i.routine && i.at >= was.at && i.text.startsWith(was.text.trim()))) return;
    before.delete(id);
    if (was.held) keep(id, draftOf(id)); else write(id, "");
  };
  for (const id of [...before.keys()]) {
    const chat = chatOf(id), late = setTimeout(show, 1500, id);
    if (!chat) { show(id); continue; }
    void window.api.chat(chat).then((items) => look(id, items), () => {}).finally(() => { clearTimeout(late); show(id); });
  }
  return window.api.onItem((of, item) => { for (const id of [...before.keys()]) if (chatOf(id) === of) look(id, [item]); });
}
export const wasWriting = () => !!(draftOf(HOME).trim() || before.has(HOME));
export function useDraft(id: string) { const scene = useScene(), draft = useSyncExternalStore(listen, () => draftOf(id)); return scene ? scene.draft ?? "" : draft; }
export function write(id: string, text: string) {
  drafts.set(id, text);
  const was = before.get(id);
  if (was?.held) keep(id, text ? `${was.text}\n${text}` : was.text, text ? undefined : was.at); else { before.delete(id); keep(id, text); }
  heard.forEach((f) => f());
  // After what is done now: a message is given away before its words are said to be gone, so it is answered where the box said.
  queueMicrotask(tellDrafts);
}
/** Puts words in a mate's box, after what is there, for its owner to go on from. */
export function begin(id: string, name: string, words: string) {
  const was = draftOf(id).trimEnd();
  write(id, was ? `${was}\n${words}` : words);
  // After the dialog they came from has given the focus back.
  setTimeout(() => { const box = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${CSS.escape(`Message ${name}`)}"]`); box?.focus(); box?.setSelectionRange(box.value.length, box.value.length); }, 60);
}
// The mates with words in their box, as the main process was told: `Api.drafting`.
let homeFor: string | undefined;
const told = new Set<string>();
/** Whose words those on the home screen are. */
export function writeFrom(mateId: string | undefined) { homeFor = mateId; tellDrafts(); }
export function tellDrafts() {
  const say = (id: string, has: boolean) => { if (has) told.add(id); else told.delete(id); void window.api.drafting(id, has).catch(() => {}); };
  const has = new Set([...drafts.keys()].filter((id) => id !== HOME && draftOf(id).trim()));
  if (homeFor && draftOf(HOME).trim()) has.add(homeFor);
  for (const id of [...told]) if (!has.has(id)) say(id, false);
  for (const id of has) if (!told.has(id)) say(id, true);
}
const listen = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };

const round = "flex size-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-offset-2";
export const hover = "transition-colors hover:bg-tint/8 hover:text-chat-foreground aria-expanded:bg-tint/8 aria-expanded:text-chat-foreground";

type ComposerProps = {
  /** Whose draft it is, and who is written to. */
  id: string; name: string;
  /** It is at work; `turn` is another value once it is at something else. */
  busy: boolean; turn: unknown;
  /** Its pane is the one in front. */
  active: boolean;
  /** Refused, the words come back and the reason is said. */
  send: (words: string, more?: { replyTo?: string }) => Promise<unknown>;
  stop: () => Promise<unknown>;
  /** Under the words, at both ends; and the line below the box, which goes without it. */
  left?: ReactNode; right?: ReactNode; foot?: ReactNode;
  /** In place of "Message <name>" while it is empty. */
  hint?: string;
  /** Words can be written, but not sent now. */
  held?: boolean;
  /** The box alone, as wide as what it is in. */
  plain?: boolean;
  /** A call: what stands over the words, and the button beside Send. */
  call?: { bar: ReactNode; button: ReactNode };
};
/** Where a person writes, in an element with `data-chat`. */
export function Composer({ id, name, busy, turn, active, send, stop, left, right, foot, hint, held, plain, call }: ComposerProps) {
  const text = useDraft(id), reply = useReply(id), words = text.trim(), field = useRef<HTMLTextAreaElement>(null);
  const [stopping, setStopping] = useState(false), sent = useRef(-Infinity);
  useEffect(() => {
    const on = document.activeElement;
    // Not from something in this chat that was just picked, nor from someone going along the tabs with the arrow keys.
    if (active && !field.current!.closest("[data-chat]")?.contains(on) && !on?.matches("[role=tab]:focus-visible")) field.current!.focus({ preventScroll: true });
  }, [active]);
  // Back at a draft, its end is where writing goes on.
  useEffect(() => { const el = field.current!; el.setSelectionRange(el.value.length, el.value.length); }, []);
  // Picked to be answered: what is written next is the answer.
  const answers = useRef(reply?.id);
  useEffect(() => { if (reply && reply.id !== answers.current) field.current!.focus({ preventScroll: true }); answers.current = reply?.id; }, [reply]);
  // Over when it is idle, or already at what was queued.
  useEffect(() => setStopping(false), [busy, turn]);

  const sendIt = async () => {
    if (!words || held) return;
    hush();
    write(id, "");
    replyTo(id, null);
    sent.current = performance.now();
    try { await (reply ? send(words, { replyTo: reply.id }) : send(words)); }
    catch (e) { complain(e); if (!draftOf(id)) { write(id, words); if (!replyOf(id)) replyTo(id, reply); } }
  };
  const stopIt = async () => {
    // Stop comes where Send was: the second half of a double click is not meant for it.
    if (performance.now() - sent.current < 600) return;
    setStopping(true);
    if (!(await attempt(stop()))) setStopping(false);
  };
  return (
    <div className={plain ? undefined : BELOW}><div className={plain ? undefined : cn(GUTTER, "pb-[7px]")}><div className={plain ? undefined : COLUMN}>
      <div className="cursor-text rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 text-[13px] leading-5 shadow-xs" onClick={(e) => { if (!(e.target as Element).closest("button, input, [role=menu], [role=dialog]")) field.current?.focus(); }}>
        {call?.bar}
        {reply && <ReplyBar key={reply.id} reply={reply} onDone={() => { replyTo(id, null); field.current?.focus(); }} />}
        <textarea ref={field} rows={1} value={text} aria-label={`Message ${name}`.trim()} placeholder={hint ?? `Message ${name}`} onChange={(e) => write(id, e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) void sendIt(); } else if (e.key === "Escape" && reply && !e.nativeEvent.isComposing) { e.preventDefault(); replyTo(id, null); } }}
          className="plain-focus block field-sizing-content max-h-[min(208px,35vh)] min-h-12 w-full resize-none bg-transparent px-2 py-1 text-chat-foreground-strong placeholder:text-chat-hint" />
        <div className="flex items-center justify-between gap-2 pt-0.5 text-chat-foreground-faint">
          {left ?? <span />}
          <div className="flex min-w-0 items-center gap-1.5">
            {right}
            {call?.button}
            {busy && <button type="button" aria-label="Stop" title="Stop" disabled={stopping} onMouseDown={(e) => e.preventDefault()} onClick={() => void stopIt()} className={cn(round, "bg-tint/15 text-foreground hover:bg-tint/20 disabled:opacity-50")}><Stop size={14} /></button>}
            {(!busy || words) && <button type="button" aria-label="Send" title="Send" disabled={!words || held} onMouseDown={(e) => e.preventDefault()} onClick={() => void sendIt()} className={cn(round, "bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-tint/15 disabled:text-chat-foreground-faint")}><ArrowUp size={16} /></button>}
          </div>
        </div>
      </div>
      {foot && <div className="mt-[9px] flex h-[22px] items-center gap-1.5 px-2.5 text-2xs text-chat-foreground-faint">{foot}</div>}
    </div></div></div>
  );
}

function ReplyBar({ reply, onDone }: { reply: Reply; onDone: () => void }) {
  const mine = reply.kind === "user" ? "your message" : reply.who, words = firstLine(reply.text);
  return (
    <div role="group" aria-label={`Replying to ${mine}`} className="appear mb-1.5 flex h-8 min-w-0 items-center gap-1.5 rounded-lg bg-tint/8 pr-1 pl-2 text-muted-foreground dark:bg-tint/4">
      <ReplyIcon size={14} />
      <span className="max-w-[60%] shrink-0 truncate">Replying to <span className="font-medium text-foreground">{mine}</span></span>
      <button type="button" title="Show the message" aria-label={`Show the message: ${words}`} onClick={(e) => reveal(e.currentTarget, { id: reply.id })} className="ml-0.5 flex min-w-0 items-center gap-1 rounded-sm transition-colors hover:text-foreground"><span className="truncate">{words}</span><ArrowUpRight size={12} className="shrink-0 opacity-70" /></button>
      <button type="button" aria-label="Cancel the reply" title="Cancel the reply" onClick={onDone} className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-tint/8 hover:text-foreground"><X size={14} /></button>
    </div>
  );
}

const APPROVALS: Record<Approval, { name: string; icon: Icon }> = {
  ask: { name: "Ask for approval", icon: Hand }, edits: { name: "Accept edits", icon: FilePen },
  auto: { name: "Approve for me", icon: ShieldCheck }, full: { name: "Full access", icon: ShieldAlert },
};
function Approvals({ mate }: { mate: Mate }) {
  const on = mate.approval ?? "ask", { name, icon: I } = APPROVALS[on];
  return (
    <Menu label={name} dots covering={false} className={cn("flex size-8 items-center justify-center rounded-md", hover)} trigger={<I size={16} strokeWidth={1.75} />} items={mate.can.approvals.map((a) => {
      const { name, icon: I } = APPROVALS[a];
      return { label: name, icon: <I size={15} />, checked: a === on, amber: a === "full", onPick: () => { if (a !== on) void attempt(window.api.update(mate.id, { approval: a })); } };
    })} />
  );
}

/** How full the conversation is. */
function Ring({ used, of }: { used: number; of: number }) {
  const part = Math.min(1, used / of), words = `${Math.round(part * 100)}% full, ${used.toLocaleString()} of ${of.toLocaleString()} tokens`, around = 2 * Math.PI * 7;
  return (
    <span role="img" aria-label={words} title={words} className={cn("flex size-[30px] shrink-0 items-center justify-center @max-[460px]:hidden", part >= 0.9 && "text-destructive")}>
      <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden className="-rotate-90">
        <circle cx={8} cy={8} r={7} className="opacity-25" /><circle cx={8} cy={8} r={7} strokeLinecap="round" strokeDasharray={around} strokeDashoffset={around * (1 - part)} />
      </svg>
    </span>
  );
}

const LINKS: Partial<Record<Link, string>> = { connecting: "Connecting", offline: "Offline", ended: "Offline", "signing-in": "Offline" };

/** Where the box would be, while nobody is signed in to the cloud this mate or app lives on. */
export function SignedOut() {
  const { waiting, start, cancel } = useSignIn(useAppState());
  return (
    <div className={BELOW}><div className={cn(GUTTER, "pb-3")}><div className={COLUMN}>
      <div className="flex h-11 items-center gap-2 rounded-xl border border-chat-composer-border bg-chat-composer-surface pr-2 pl-3.5 text-[13px] text-chat-foreground-faint shadow-xs">
        <span role="status" className="min-w-0 flex-1 truncate">{waiting ? "Finish in your browser" : "Offline"}</span>
        {waiting ? <Button kind="plain" onClick={cancel}>Cancel</Button> : <Button onClick={start}>Sign in</Button>}
      </div>
    </div></div></div>
  );
}

/** Mates Cloud, asleep: beside the Mac that stands in for it. */
function Away() {
  const state = useAppState(), words = `${cloudName(state)} is offline`;
  return <span role="img" aria-label={words} title={words} className="relative mr-1.5 flex shrink-0 opacity-70"><ServerMark state={state} size={13} /><Asleep size={7} className="absolute -top-0.5 -right-1.5 overflow-visible" /></span>;
}

/** `home`: on the home screen, where another mate can be chosen, and which writes for itself. */
export function Prompt({ mate, active, home }: { mate: Mate; active: boolean; home?: { chooser: ReactNode; send: (words: string) => Promise<unknown> } }) {
  const can = useCan(mate.id), state = useAppState(), { cloud } = state;
  const there = mate.home === "cloud", place = placeName(state, mate.home), Where = !there ? Laptop : state.cloud.server?.own ? Server : Cloud, Inside = there ? Monitor : Folder;
  const offline = isOffline(mate, state), gone = offline && there; // there is nothing to choose for it
  // Neither the plan here nor Mates Cloud can answer; Chat.tsx says why.
  const stuck = !there && !!state.agents && !state.agents[mate.agent].ok && cloud.link !== "ready";
  const trouble = (there ? LINKS[cloud.link] ?? cloud.account?.blocked : null) || (offline || stuck ? "Offline" : null); // why it may not answer now
  // Mates Cloud went in the middle of something: only the person can say that this Mac is to answer.
  const mayStandIn = !!mate.held && mate.sides.includes("mac") && hostReady(state, "mac") && !isCut();
  // Words already written stay in sight.
  const wrote = useDraft(home ? HOME : mate.id), kept = useRef(false);
  if (wrote) kept.current = true;
  if (!home && gone && isEnded(state) && !mayStandIn && !kept.current) return <SignedOut />;
  return (
    <Composer id={home ? HOME : mate.id} name={mate.name} hint={home && `Ask ${mate.name}`} held={offline || stuck} plain={!!home} busy={!home && mate.status !== "idle"} turn={mate.since} active={active} send={(words, more) => home ? home.send(words) : window.api.send(mate.id, words, more).then(() => typedInCall(mate.id, words))} stop={() => window.api.stop(mate.id)}
      call={!home ? { bar: <CallBar of={mate} />, button: <CallButton of={mate} disabled={offline || stuck} /> } : undefined}
      left={<div className={cn("flex items-center", home && "min-w-0")}>
        {home?.chooser}
        {!gone && <Menu label="Add" covering={false} className={cn("flex size-8 items-center justify-center rounded-md", hover)} trigger={<Plus size={16} />} items={[
        ...(can.files ? [{ label: "Files", icon: <Folder size={16} />, onPick: () => void attempt(window.api.openFiles(mate.id)) }] : []),
        { label: "Routine", icon: <CalendarClock size={16} />, onPick: () => showPanel("routines", mate.id) },
        ...(can.notes ? [{ label: "Note", icon: <SquarePen size={16} />, onPick: () => openNotes(mate.id) }] : []),
        ]} />}
        {!gone && can.approvals.length > 0 && <Approvals mate={mate} />}
      </div>}
      right={<>
        {mayStandIn && <Button onClick={() => void attempt(window.api.standIn(mate.id))}>Answer on this Mac</Button>}
        {!gone && (can.agents || can.models) && <ModelPicker value={runsOf(mate)} host={mate.host} state={state} onChange={(to) => attempt(window.api.update(mate.id, changeTo(mate, to)))} className={cn("flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 font-medium text-chat-foreground", hover)} />}
        {mate.context && mate.context.of > 0 && <Ring {...mate.context} />}
      </>}
      foot={<>
        <span title={place} className="flex min-w-0 shrink-[2] items-center gap-1 px-1.5"><Where size={13} className="shrink-0" /><span className="truncate">{place}</span></span>
        {mate.away && <Away />}
        <button type="button" title={there ? "Open its computer" : "Open its folder"} onClick={() => (there ? showPanel("computer", mate.id) : void attempt(window.api.openFiles(mate.id)))} className={cn("flex h-[22px] min-w-0 items-center gap-1 rounded-md px-1.5 font-medium", hover)}><Inside size={13} className="shrink-0" /><span className="truncate">{there ? "Home" : mate.name}</span></button>
        {trouble && <span role="status" className="min-w-0 truncate px-1.5" title={trouble}>{trouble}</span>}
        {trouble && trouble === cloud.account?.blocked && cloud.account.step && <button type="button" onClick={takeStep} className={cn("h-[22px] shrink-0 rounded-md px-1.5 font-medium text-foreground", hover)}>{cloud.account.step}</button>}
      </>}
    />
  );
}
