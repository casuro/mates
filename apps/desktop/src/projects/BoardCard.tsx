import { type KeyboardEvent, type PointerEvent } from "react";
import { ArrowRight } from "../icons";
import { ago, cn, elapsed, useNow, when } from "../lib";
import type { Card, Who } from "../types";
import { StatusBadge } from "./StatusBadge";
import { WhoMark } from "./WhoMark";

/** How the work of a mate or an agent stands, where that says something its lane does not. */
export function StateLine({ card }: { card: Card }) {
  const { work } = card, working = work?.state === "working", now = useNow(1000, working);
  if (!work || work.state === "done") return null;
  const words = work.state === "needs_you" ? work.question : work.state === "failed" ? work.reason : undefined;
  if (words) return <span className="line-clamp-3 text-xs leading-[18px] [overflow-wrap:anywhere] text-muted-foreground"><StatusBadge card={card} /> {words}</span>;
  return <span className="flex items-center gap-1.5 text-xs leading-[18px] text-muted-foreground"><StatusBadge card={card} />{working && work.startedAt && <span className="min-w-0 truncate tabular-nums">{elapsed(now - work.startedAt)}</span>}</span>;
}

const Name = ({ who }: { who: Who }) => <span title={who.name} className="flex min-w-0 items-center gap-1"><WhoMark who={who} size={16} /><span className="min-w-0 truncate">{who.name}</span></span>;

export function BoardCard({ card, now, on, lifted, onOpen, onKeyDown, onPointerDown }: {
  card: Card; now: number; /** Its sheet is open. */ on: boolean; /** Its copy is under the pointer. */ lifted: boolean;
  onOpen: () => void; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void; onPointerDown?: (e: PointerEvent<HTMLElement>) => void;
}) {
  const { creator, assignee } = card, needs = card.needsYou, alone = !assignee || (assignee.kind === creator.kind && assignee.id === creator.id);
  return (
    <button type="button" data-card={card._id} aria-current={on || undefined} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight" onClick={onOpen} onKeyDown={onKeyDown} onPointerDown={onPointerDown}
      className={cn("plain-focus flex w-full flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        needs ? "border-casuro-orange/50 bg-[color-mix(in_srgb,var(--color-casuro-orange)_9%,var(--card))] hover:border-casuro-orange/80" : cn("border-border bg-card dark:bg-[#1e1e1e]", on ? "border-ring!" : "hover:border-input dark:hover:bg-[#242424]"), lifted && "opacity-35")}>
      <span className="line-clamp-3 text-[13px] leading-[18px] [overflow-wrap:anywhere] text-foreground">{card.title}</span>
      <StateLine card={card} />
      <span className="flex w-full min-w-0 items-center gap-1 text-2xs leading-4 text-muted-foreground">
        <Name who={creator} />
        {!alone && <><ArrowRight size={10} className="opacity-60" /><Name who={assignee} /></>}
        <span title={when(card.createdAt)} className="ml-auto shrink-0 pl-1.5 tabular-nums">{ago(card.createdAt, now)}</span>
      </span>
    </button>
  );
}
