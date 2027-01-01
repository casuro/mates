import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueries, useQuery } from "convex/react";
import { api, type Id } from "./convex";
import { meFirst, peopleIn, type BoardColumn, type BoardPeople, type Card, type Project } from "./projects";
import { useSession } from "./session";

// Projects and their cards as the screens read them, live from Convex.

/** `undefined` while it is asked, an Error when it was refused. */
type Asked<T> = T | undefined | Error;

export function useProjects(organizationId: Id<"organizations">): Asked<Project[]> {
  const { list } = useQueries({ list: { query: api.mates.projects.list, args: { organizationId } } }) as {
    list: Asked<{ projects: Project[] }>;
  };
  return list instanceof Error ? list : list?.projects;
}

export function useCards(projectId: string): Asked<Card[]> {
  const { list } = useQueries({ list: { query: api.mates.board.list, args: { projectId } } }) as { list: Asked<{ cards: Card[] }> };
  return list instanceof Error ? list : list?.cards;
}

export function useMyId(): string {
  const session = useSession();
  return session.status === "ready" ? session.user._id : "";
}

/** Whom a card of this project may be given to, the reader first. */
export function usePeople(organizationId: Id<"organizations">, project: Project | undefined): BoardPeople | undefined {
  const everyone = useQuery(api.mates.board.people, { organizationId });
  const myId = useMyId();
  return useMemo(
    () => everyone && project && peopleIn({ ...everyone, users: meFirst(everyone.users, myId) }, project, myId),
    [everyone, project, myId],
  );
}

/** Moves a card to the end of another column, drawn there at once. */
export function useMoveCard(projectId: string): (cardId: string, column: BoardColumn) => Promise<unknown> {
  const move = useMutation(api.mates.board.move);
  return useMemo(() => {
    const moved = move.withOptimisticUpdate((store, { cardId, column }) => {
      const args = { projectId: projectId as Id<"mateProjects"> };
      const now = store.getQuery(api.mates.board.list, args);
      if (!now) return;
      const rank = Math.max(0, ...now.cards.filter((card) => card.column === column).map((card) => card.rank)) + 1;
      store.setQuery(api.mates.board.list, args, {
        cards: now.cards.map((card) => (card._id === cardId ? { ...card, column, rank } : card)),
      });
    });
    return (cardId, column) => moved({ cardId: cardId as Id<"mateBoardCards">, column });
  }, [move, projectId]);
}

/** The time, moved on every `every` milliseconds. */
export function useNow(every: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}
