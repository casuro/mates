// The look of the lanes is after Orca's workspace board (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/sidebar. See THIRD_PARTY_NOTICES.md.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { CloudOff, Plus, Search, X } from "../icons";
import { Button, IconButton } from "../kit";
import { attempt, cn, useNow } from "../lib";
import { open, useAppState } from "../panes";
import { useEnded } from "../panels/ended";
import type { BoardPeople, Card, Who } from "../types";
import { AssigneePicker } from "./AssigneePicker";
import { BOARD_COLUMNS, BOARD_LIMITS, type BoardColumn } from "./board";
import { BoardCard } from "./BoardCard";
import { CardSheet } from "./CardSheet";
import { useCardToOpen } from "./card-to-open";
import { moveCard, useBoard, usePeople, useProject } from "./data";
import { useCardDrag, type Landing } from "./drag";
import { LaneMark, LANES } from "./lanes";
import { byKey, found, lanesOf, listed } from "./order";
import { ProjectSwitch } from "./ProjectSwitch";

/** As many done cards as the server lists; the project knows how many there are. */
const DONE_SHOWN = 50;

/** A project's board, filling its pane. */
export function Board({ projectId }: { projectId: string }) {
  const project = useProject(projectId), { cards, error, again, moves } = useBoard(projectId), people = usePeople(), { mates, projects, cloud: { account } } = useAppState(), still = useEnded(), now = useNow(30_000), api = window.api.projects;
  const [text, setText] = useState(""), [adding, setAdding] = useState<BoardColumn | null>(null), [shown, setShown] = useState<string | null>(null), [said, setSaid] = useState(""), box = useRef<HTMLDivElement>(null);
  useCardToOpen(projectId, setShown);
  const all = lanesOf(cards ?? [], moves), lanes = text.trim() ? lanesOf(found(cards ?? [], text), moves) : all;
  const put = (card: Card, to: Landing) => { setSaid(`${card.title}: ${LANES[to.column].name}`); return moveCard(lanes[to.column], card, to.column, to.at); };
  const { now: drag, start, wasDrag } = useCardDrag((card, to) => void put(card, to));

  // A card moved by key goes on having the keyboard in its new lane, where it is drawn anew.
  const follow = useRef<string | null>(null);
  useEffect(() => { if (!follow.current) return; const el = box.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(follow.current)}"]`); follow.current = null; el?.focus(); el?.scrollIntoView({ block: "nearest", inline: "nearest" }); });
  // The sheet takes the right of the board: the card it is of stays in sight.
  useEffect(() => { if (shown) box.current?.querySelector(`[data-card="${CSS.escape(shown)}"]`)?.scrollIntoView({ block: "nearest", inline: "center" }); }, [shown]);
  const keys = (card: Card) => (e: KeyboardEvent<HTMLElement>) => {
    if (!e.key.startsWith("Arrow") || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const to = byKey(lanes, card, e.key);
    e.preventDefault();
    if (!to) return;
    if (e.altKey) { if (!still) { follow.current = card._id; void put(card, to); } return; }
    // Without Option the keyboard goes to the card there: beside, the one at the same height.
    const lane = BOARD_COLUMNS.indexOf(card.column), at = lanes[card.column].findIndex((c) => c._id === card._id), by = e.key === "ArrowLeft" ? -1 : 1;
    let next: Card | undefined;
    if (to.column === card.column) next = lanes[card.column][at + (e.key === "ArrowUp" ? -1 : 1)];
    else for (let i = lane + by; !next && BOARD_COLUMNS[i]; i += by) next = lanes[BOARD_COLUMNS[i]][Math.min(at, lanes[BOARD_COLUMNS[i]].length - 1)];
    if (next) box.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(next._id)}"]`)?.focus();
  };

  if (!project) return null;
  const card = shown ? cards?.find((c) => c._id === shown) : undefined, chat = card?.work?.chat, mate = chat && !chat.url && mates.some((m) => m.id === chat.mateId);
  return (
    <div ref={box} className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        <ProjectSwitch project={project} still={still} />
        <label className="flex h-7 w-52 min-w-24 shrink items-center gap-1.5 rounded-md bg-tint/8 px-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/50">
          <Search size={13} />
          <input aria-label="Search the board" placeholder="Search" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && text) { e.stopPropagation(); setText(""); } }} className="plain-focus min-w-0 flex-1 bg-transparent text-[13px] text-foreground" />
          {text && <button type="button" aria-label="Clear the search" onClick={() => setText("")} className="plain-focus flex shrink-0 hover:text-foreground"><X size={12} /></button>}
        </label>
      </div>
      <span role="status" className="sr-only">{said}</span>
      {error && !cards ? <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground"><CloudOff size={18} />{error}<Button kind="quiet" small onClick={again}>Try again</Button></div> : (
        <div data-lanes className={cn("grid min-h-0 flex-1 auto-cols-[minmax(232px,1fr)] grid-flow-col grid-rows-[minmax(0,1fr)] gap-2 overflow-x-auto overflow-y-hidden pb-3 pl-3", card ? "pr-3 @min-[620px]:pr-[372px]" : "pr-3")}>
          {BOARD_COLUMNS.map((column) => {
            const { name, color } = LANES[column], lane = lanes[column], whole = all[column].length, count = column === "done" && whole >= DONE_SHOWN ? Math.max(whole, project.counts.done) : whole, over = drag?.to?.column === column ? drag.to.at : -1;
            const line = (i: number) => over === i && <span aria-hidden className={cn("pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-casuro-blue", i < lane.length ? "-top-[4px]" : "-bottom-[4px]")} />;
            return (
              <section key={column} data-lane={column} aria-label={name} style={{ "--lane": color } as CSSProperties}
                className={cn("group/lane flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-t-2 border-border border-t-(--lane) bg-[color-mix(in_srgb,var(--lane)_4%,var(--chat-canvas))] transition-colors dark:bg-[color-mix(in_srgb,var(--lane)_5%,var(--chat-canvas))]", over >= 0 && "bg-[color-mix(in_srgb,var(--lane)_10%,var(--chat-canvas))]!")}>
                <div className="flex h-9 shrink-0 items-center gap-1.5 pr-1.5 pl-2.5">
                  <LaneMark column={column} />
                  <span className="flex min-w-0 items-baseline gap-1.5"><h2 className="min-w-0 truncate text-xs font-semibold">{name}</h2>
                  {cards && <span className="text-2xs text-muted-foreground tabular-nums">{text.trim() && whole ? `${lane.length} / ${count}` : count}</span>}</span>
                  {!still && <IconButton label={`New card in ${name}`} aria-expanded={adding === column} onClick={() => setAdding(adding === column ? null : column)} className="ml-auto"><Plus size={14} /></IconButton>}
                </div>
                <div data-list className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pt-1 pb-2">
                  {adding === column && <NewCard people={people} name={name} onClose={() => setAdding(null)} onAdd={(title, who) => attempt(api.addCard({ projectId, title, column, ...(who ? { assignee: { kind: who.kind, id: who.id } } : {}) }))} />}
                  <ul className="flex flex-col gap-1.5">
                    {lane.map((c, i) => (
                      <li key={c._id} className="relative">
                        {line(i)}{i === lane.length - 1 && line(lane.length)}
                        <BoardCard card={c} now={now} on={shown === c._id} lifted={drag?.id === c._id} onOpen={() => { if (!wasDrag()) setShown(c._id); }} onKeyDown={keys(c)} onPointerDown={still ? undefined : start(c)} />
                      </li>
                    ))}
                  </ul>
                  {cards && !lane.length && adding !== column && <div className="flex h-16 shrink-0 items-center justify-center rounded-md border border-dashed border-input text-2xs text-muted-foreground">{whole ? "No matches" : "Empty"}</div>}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {card && <CardSheet key={card._id} card={card} people={people} still={still} {...(project.inbox ? { projects: listed(projects ?? []).filter((p) => !p.inbox), onMove: (to: string) => attempt(api.changeCard(card._id, { projectId: to })) } : {})} onClose={() => setShown(null)}
        onUpdate={(patch) => attempt(api.changeCard(card._id, patch))} onStart={card.work?.approvalId || (card.assignee && people.own.includes(card.assignee.id)) ? () => attempt(api.startCard(card._id)) : undefined}
        onRemove={account?.admin || chat || (card.creator.kind === "user" ? card.creator.id === account?.userId : mates.some((m) => m.id === card.creator.id)) ? () => attempt(api.removeCard(card._id)) : undefined}
        onOpenChat={chat?.url ? () => void attempt(window.api.openLink(chat.url!)) : mate ? () => open({ mateId: chat.mateId }) : undefined} />}
    </div>
  );
}

/** One line at the top of a lane: Enter makes the card and leaves the line for the next. */
function NewCard({ people, name, onAdd, onClose }: { people: BoardPeople; name: string; onAdd: (title: string, who: Who | null) => Promise<boolean>; onClose: () => void }) {
  const [title, setTitle] = useState(""), [who, setWho] = useState<Who | null>(null), [busy, setBusy] = useState(false), row = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), words = title.trim();
  const add = async () => { if (!words || busy) return; setBusy(true); if (await onAdd(words, who)) setTitle(""); setBusy(false); field.current?.focus(); };
  return (
    <div ref={row} onBlur={(e) => { if (!words && !who && e.relatedTarget && !row.current?.contains(e.relatedTarget)) onClose(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
      className="mb-1.5 flex shrink-0 items-center gap-1 rounded-lg border border-ring bg-card py-1 pr-1 pl-2.5 dark:bg-[#1e1e1e]">
      <input ref={field} autoFocus aria-label={`New card in ${name}`} placeholder="New card" value={title} maxLength={BOARD_LIMITS.TITLE_MAX} aria-busy={busy} onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void add(); } }} className="plain-focus h-6 min-w-0 flex-1 bg-transparent text-[13px]" />
      <AssigneePicker compact value={who ?? undefined} people={people} onChange={setWho} />
    </div>
  );
}
