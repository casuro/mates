"use client";

import { Fragment } from "react";
import { CheckCircle, Circle, CircleHalf, Eye, Plus } from "@phosphor-icons/react/ssr";
import type { BoardColumn, BoardPeople, Card, Who } from "@/lib/project-board";
import { COLUMN_LABEL, type Place } from "@/lib/board-view";
import { BLOCK, PANEL } from "@/components/brand/corners";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { AddCard } from "./add-card";
import { CardFace } from "./board-card";
import { LANE_TONE } from "./colors";

const ICON = { todo: Circle, in_progress: CircleHalf, in_review: Eye, done: CheckCircle } satisfies Record<BoardColumn, typeof Circle>;

/** Said to a screen reader on every card (project-board draws it once). */
export const CARD_KEYS_ID = "board-card-keys";

export function BoardLane({
  column,
  cards,
  total,
  now,
  note,
  loading,
  moving,
  place,
  adding,
  people,
  onAdding,
  onAdd,
  onOpen,
  onPress,
  onKey,
  onLeave,
}: {
  column: BoardColumn;
  /** Those shown, in order. */
  cards: Card[];
  /** How many the lane holds, a search aside. */
  total: number;
  now: number;
  /** Said in the lane while it shows no card. */
  note: string | null;
  loading: boolean;
  /** The card picked up, wherever it is from. */
  moving: string | null;
  /** Where it would land, when that is in this lane. */
  place: Place | null;
  adding: boolean;
  people: BoardPeople;
  onAdding: (open: boolean) => void;
  onAdd: (title: string, assignee: Who | null) => Promise<boolean>;
  onOpen: (card: Card) => void;
  onPress: (event: React.PointerEvent<HTMLElement>, card: Card) => void;
  onKey: (event: React.KeyboardEvent<HTMLElement>, card: Card) => void;
  onLeave: () => void;
}) {
  const Icon = ICON[column];
  const tone = LANE_TONE[column];
  const label = COLUMN_LABEL[column];
  // The line is drawn before the card that would come after it, counted without the one picked up.
  const others = cards.filter((card) => card._id !== moving);
  const before = place ? (others[place.index]?._id ?? null) : null;
  return (
    <section
      data-lane={column}
      aria-label={label}
      className={cn(PANEL, "relative flex min-h-0 min-w-0 snap-center flex-col overflow-hidden transition-shadow", tone.tint, place && "ring-1 ring-casuro-dark/20 ring-inset")}
    >
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-0.5", tone.edge)} />
      <header className="flex h-9 shrink-0 items-center gap-1.5 pt-0.5 pr-1.5 pl-3">
        <Icon aria-hidden weight={column === "todo" ? "regular" : "fill"} className={cn("size-3.5 shrink-0", tone.icon)} />
        <h2 className="truncate text-[12px] font-medium text-casuro-dark">{label}</h2>
        <span className="ml-0.5 text-[11px] text-casuro-dark/55 tabular-nums">{cards.length === total ? total : `${cards.length} / ${total}`}</span>
        <button
          type="button"
          aria-label={`New card in ${label}`}
          title="New card"
          // Held down, the field it opens or closes keeps the focus.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onAdding(!adding)}
          className="ml-auto flex size-7 cursor-pointer items-center justify-center rounded-md text-casuro-dark/60 outline-hidden transition-colors hover:bg-casuro-dark/[0.07] hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/25"
        >
          <Plus className="size-3.5" />
        </button>
      </header>
      <div data-lane-list="" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain px-1.5 pt-1.5 pb-3">
        {adding && (
          <div className="mb-1.5">
            <AddCard people={people} onAdd={onAdd} onClose={() => onAdding(false)} />
          </div>
        )}
        {loading && <Skeleton className={cn(BLOCK, "h-16 bg-casuro-dark/[0.05]")} />}
        <ul className="relative space-y-1.5">
          {cards.map((card) => (
            <Fragment key={card._id}>
              {place && before === card._id && <DropLine />}
              <li>
                <div
                  data-card={card._id}
                  role="button"
                  tabIndex={0}
                  aria-describedby={CARD_KEYS_ID}
                  aria-label={card.title}
                  aria-roledescription="card"
                  onPointerDown={(e) => onPress(e, card)}
                  onClick={() => onOpen(card)}
                  onKeyDown={(e) => onKey(e, card)}
                  onBlur={onLeave}
                  className={cn(
                    BLOCK,
                    "group/card cursor-pointer outline-hidden select-none focus-visible:ring-2 focus-visible:ring-casuro-dark/35 [-webkit-touch-callout:none]",
                    moving === card._id && "opacity-40",
                  )}
                >
                  <CardFace card={card} now={now} />
                </div>
              </li>
            </Fragment>
          ))}
          {place && before === null && others.length > 0 && <DropLine />}
        </ul>
        {note && !adding && !loading && (
          <div className={cn(BLOCK, "flex h-16 items-center justify-center border border-dashed border-casuro-dark/15 text-[11px] text-casuro-dark/50")}>{note}</div>
        )}
      </div>
    </section>
  );
}

/** Where a card would land. It takes no room, so nothing moves under the pointer. */
function DropLine() {
  return (
    <li aria-hidden role="presentation" className="relative !my-0 h-0">
      <span className={"absolute inset-x-0.5 -top-1 h-0.5 rounded-full bg-casuro-dark"} />
    </li>
  );
}
