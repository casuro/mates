"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { MagnifyingGlass, X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { BOARD_COLUMNS, type BoardColumn, type BoardPeople, type Card, type Project, type Who } from "@/lib/project-board";
import { COLUMN_LABEL, laneCards, matchesSearch, meFirst, neighbours, rankBetween, staysPut, stepPlace, type Place } from "@/lib/board-view";
import { MatesSectionHeader } from "@/components/mates/mates-section-header";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { cn } from "@/lib/utils";
import { CardFace } from "./board-card";
import { BoardLane, CARD_KEYS_ID } from "./board-lane";
import { CardSheet } from "./card-sheet";
import { said } from "./said";
import { useCardDrag } from "./use-card-drag";
import { MateLooks, useMyId } from "./who";

// One project's board: four lanes of cards that people, mates and outside
// agents make and do alike. A card is dragged, or picked up with Space and
// moved with the arrow keys; a click opens it beside the board.

const NOBODY: BoardPeople = { users: [], mates: [], outside: [] };
const cardIdOf = (card: Card) => card._id as Id<"mateBoardCards">;

export function ProjectBoard({ organizationId, projectId }: { organizationId: Id<"organizations">; projectId: string }) {
  const projects = useQuery(api.mates.projects.list, { organizationId })?.projects;
  const project = projects?.find((p) => p._id === projectId);
  if (projects && !project) {
    return (
      <>
        <MatesSectionHeader page="Projects" />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
          <p className="text-sm font-medium text-casuro-dark">Project not found</p>
          <Link href="/" className="mt-2 text-sm text-muted-foreground underline-offset-4 hover:text-casuro-dark hover:underline">
            Back to Home
          </Link>
        </div>
      </>
    );
  }
  return (
    <MateLooks organizationId={organizationId}>
      <OpenBoard organizationId={organizationId} project={project} others={projects?.filter((p) => !p.inbox && p._id !== projectId) ?? []} />
    </MateLooks>
  );
}

/** `project` is absent while it loads. */
function OpenBoard({ organizationId, project, others }: { organizationId: Id<"organizations">; project: Project | undefined; others: Project[] }) {
  const router = useRouter();
  const projectId = project?._id as Id<"mateProjects"> | undefined;
  const list = useQuery(api.mates.board.list, projectId ? { projectId } : "skip");
  const everyone = useQuery(api.mates.board.people, { organizationId });
  const myId = useMyId();
  const { isAdmin } = useIsAdmin();
  const create = useMutation(api.mates.board.create);
  const update = useMutation(api.mates.board.update);
  const start = useMutation(api.mates.board.start);
  const remove = useMutation(api.mates.board.remove);
  const answer = useMutation(api.mates.approvals.decide);
  const myMates = useQuery(api.mates.index.list, { organizationId });
  const move = useMutation(api.mates.board.move);
  // Drawn where it was dropped at once; the server's own order takes over with its answer.
  const place = useMemo(
    () =>
      move.withOptimisticUpdate((store, { cardId, column, beforeId, afterId }) => {
        const now = projectId && store.getQuery(api.mates.board.list, { projectId });
        if (!now) return;
        const find = (id: string | undefined) => now.cards.find((c) => c._id === id);
        const rank = rankBetween(find(afterId), find(beforeId));
        store.setQuery(api.mates.board.list, { projectId }, { ...now, cards: now.cards.map((c) => (c._id === cardId ? { ...c, column, rank } : c)) });
      }),
    [move, projectId],
  );

  const cards = useMemo<Card[]>(() => list?.cards ?? [], [list]);
  const people = useMemo<BoardPeople>(() => (everyone ? { ...everyone, users: meFirst(everyone.users, myId) } : NOBODY), [everyone, myId]);
  // The list is of their own mates, and people.outside of their own agents.
  const own = useMemo(() => new Set<string>([...(myMates ?? []).map((mate) => mate._id), ...people.outside.map((agent) => agent.id)]), [myMates, people]);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<BoardColumn | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = cards.find((card) => card._id === openId);
  const now = useMinute();

  const lanes = useMemo(
    () =>
      BOARD_COLUMNS.map((column) => {
        const all = laneCards(cards, column);
        return { column, all, shown: all.filter((card) => matchesSearch(card, query)) };
      }),
    [cards, query],
  );
  const lane = (column: BoardColumn) => lanes.find((l) => l.column === column)!;

  const put = async (card: Card, to: Place) => {
    const { all, shown } = lane(to.column);
    if (staysPut(shown, card, to)) return;
    const { above, below } = neighbours(all, shown, card._id, to.index);
    try {
      await place({
        cardId: cardIdOf(card),
        column: to.column,
        ...(above ? { afterId: cardIdOf(above) } : {}),
        ...(below ? { beforeId: cardIdOf(below) } : {}),
      });
    } catch (e) {
      toast.error(said(e, "Could not move the card"));
    }
  };

  // --- With a pointer ---
  const board = useRef<HTMLDivElement>(null);
  const { drag, ghost, press, wasDrag } = useCardDrag({
    board,
    canLeave: !!project && (project.isDefault || !!project.inbox),
    onDrop: ({ card, place: to, project: into }) => {
      if (into) {
        update({ cardId: cardIdOf(card), projectId: into as Id<"mateProjects"> }).catch((e: unknown) => toast.error(said(e, "Could not move the card")));
      } else if (to) void put(card, to);
    },
  });

  // --- With the keys ---
  const [held, setHeld] = useState<{ card: Card; place: Place } | null>(null);
  const [heard, setHeard] = useState("");
  // Another lane draws the card anew: the focus follows it there.
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (!refocus.current || held) return;
    const el = board.current?.querySelector<HTMLElement>(`[data-card="${refocus.current}"]`);
    refocus.current = null;
    el?.focus();
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [cards, held]);

  const onKey = (event: React.KeyboardEvent<HTMLElement>, card: Card) => {
    const { key } = event;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!held) {
      if (key === "Enter") {
        event.preventDefault();
        setOpenId(card._id);
      } else if (key === " ") {
        event.preventDefault();
        setHeld({ card, place: { column: card.column, index: lane(card.column).shown.findIndex((c) => c._id === card._id) } });
        setHeard(`${card.title}, picked up. Arrow keys move it, Space puts it down, Escape leaves it.`);
      }
      return;
    }
    if (key === "Escape") {
      event.preventDefault();
      setHeld(null);
      setHeard("Left where it was.");
    } else if (key === " " || key === "Enter") {
      event.preventDefault();
      refocus.current = held.card._id;
      setHeard(`Put down in ${COLUMN_LABEL[held.place.column]}.`);
      void put(held.card, held.place);
      setHeld(null);
    } else if (key.startsWith("Arrow")) {
      event.preventDefault();
      const next = stepPlace(held.place, key, BOARD_COLUMNS, (column) => lane(column).shown.filter((c) => c._id !== held.card._id).length);
      if (!next) return;
      setHeld({ ...held, place: next });
      setHeard(`${COLUMN_LABEL[next.column]}, place ${next.index + 1}.`);
      board.current?.querySelector(`[data-lane="${next.column}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  const moving = drag?.card._id ?? held?.card._id ?? null;
  const target = drag ? drag.place : (held?.place ?? null);
  const bare = cards.length === 0;

  const add = async (column: BoardColumn, title: string, assignee: Who | null) => {
    if (!projectId) return false;
    try {
      await create({ projectId, title, column, ...(assignee ? { assignee: { kind: assignee.kind, id: assignee.id } } : {}) });
      return true;
    } catch (e) {
      toast.error(said(e, "Could not make the card"));
      return false;
    }
  };

  const chat = open?.work?.chat;
  // As mates/board.ts decides it: an admin, or whose card it is, by their own hand, their mate's or their chat.
  const mayRemove = !!open && (isAdmin || open.creator.id === myId || !!chat || !!own.has(open.creator.id));
  return (
    <>
      <MatesSectionHeader page={project?.name ?? ""} actions={<Search value={query} onChange={setQuery} />} />
      <p id={CARD_KEYS_ID} className="sr-only">
        Enter opens it. Space picks it up.
      </p>
      <p aria-live="assertive" className="sr-only">
        {heard}
      </p>
      <div
        ref={board}
        className={cn(
          "grid min-h-0 flex-1 auto-cols-[80%] grid-flow-col grid-rows-[minmax(0,1fr)] gap-2 overflow-x-auto overflow-y-hidden px-3 pt-1 pb-3 sm:auto-cols-[minmax(15.5rem,1fr)] sm:px-4 sm:pb-4",
          // Settling on a lane would fight the scroll of a card held at the edge.
          !drag && "snap-x snap-mandatory scroll-px-3 sm:snap-none",
        )}
      >
        {lanes.map(({ column, all, shown }) => (
          <BoardLane
            key={column}
            column={column}
            cards={shown}
            total={all.length}
            now={now}
            note={shown.length ? null : all.length ? "No matches" : bare ? null : "Empty"}
            loading={list === undefined}
            moving={moving}
            place={target?.column === column ? target : null}
            adding={adding === column}
            people={people}
            onAdding={(on) => setAdding((was) => (on ? column : was === column ? null : was))}
            onAdd={(title, assignee) => add(column, title, assignee)}
            onOpen={(card) => {
              if (!wasDrag()) setOpenId(card._id);
            }}
            onPress={press}
            onKey={onKey}
            onLeave={() => setHeld(null)}
          />
        ))}
      </div>

      {drag &&
        createPortal(
          <div ref={ghost} aria-hidden style={{ width: drag.width, transform: "translate3d(-9999px, 0, 0)" }} className="pointer-events-none fixed top-0 left-0 z-50">
            <CardFace card={drag.card} now={now} className="rotate-[1.5deg] border-casuro-dark/25 shadow-lg" />
          </div>,
          document.body,
        )}

      <CardSheet
        card={open ?? null}
        people={everyone && people}
        own={own}
        from={project?.name}
        // The team's card stays in the team's sight.
        projects={project?.isDefault ? others.filter((p) => p.visibility === "team") : others}
        onMove={
          project && (project.isDefault || project.inbox) && open
            ? (into) => update({ cardId: cardIdOf(open), projectId: into as Id<"mateProjects"> })
            : undefined
        }
        onClose={() => setOpenId(null)}
        onUpdate={async (patch) => {
          if (open) await update({ cardId: cardIdOf(open), ...patch });
        }}
        onStart={async () => {
          if (!open) return;
          const approvalId = open.work?.approvalId;
          if (approvalId) await answer({ approvalId: approvalId as Id<"mateApprovalRequests">, decision: "approved" });
          else await start({ cardId: cardIdOf(open) });
        }}
        onRemove={
          mayRemove
            ? async () => {
                await remove({ cardId: cardIdOf(open) });
                setOpenId(null);
              }
            : undefined
        }
        onOpenChat={chat ? () => router.push(chat.channelId ? `/mates/channels/${chat.channelId}` : `/mates/${chat.mateId}`) : undefined}
      />
    </>
  );
}

function Search({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex h-8 w-36 items-center gap-1.5 rounded-full bg-casuro-muted px-2.5 text-casuro-dark focus-within:ring-1 focus-within:ring-casuro-dark/25 sm:w-52">
      <MagnifyingGlass aria-hidden className="size-3.5 shrink-0 text-casuro-dark/55" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onChange("")}
        placeholder="Search"
        aria-label="Search cards"
        className="min-w-0 flex-1 bg-transparent text-base outline-hidden placeholder:text-casuro-dark/50 md:text-[13px]"
      />
      {value && (
        <button type="button" aria-label="Clear search" onClick={() => onChange("")} className="cursor-pointer text-casuro-dark/55 hover:text-casuro-dark">
          <X className="size-3" />
        </button>
      )}
    </label>
  );
}

/** The time, moved on each minute: what a card's age is measured against. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
