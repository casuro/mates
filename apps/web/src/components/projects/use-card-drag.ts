"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardColumn, Card } from "@/lib/project-board";
import { indexAt, type Place } from "@/lib/board-view";

// Dragging a card with a mouse, a pen or a finger, by pointer events. The
// page marks its lanes with data-lane, each lane's list with data-lane-list
// and each card with data-card; where the pointer is over them says where
// the card would land. The card itself stays where it is until it is let
// go: a copy follows the pointer and a line marks the place.

/** How far a mouse moves before a press is a drag, and how long a finger rests before it is. */
const MOVE_PX = 5;
const HOLD_MS = 220;
/** How near an edge scrolls what is under it, and by how much a frame. */
const EDGE_PX = 44;
const SCROLL_PX = 9;

/** `project`: a project in the sidebar it is held over (data-project-drop). */
export type Drag = { card: Card; width: number; place: Place | null; project: string | null };

export function useCardDrag({
  board,
  canLeave,
  onDrop,
}: {
  board: React.RefObject<HTMLElement | null>;
  /** Whether a card may be dropped on another project in the sidebar (out of the default project or an Inbox). */
  canLeave: boolean;
  onDrop: (drag: Drag) => void;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  const live = useRef<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  // A drag ends in a click on the card it began on, which must not open it.
  const dragged = useRef(false);
  const latest = useRef({ canLeave, onDrop });
  useEffect(() => {
    latest.current = { canLeave, onDrop };
  });

  // A held card moves instead of the page under the finger. Listening from
  // the start: Safari ignores a listener added once a touch has begun.
  useEffect(() => {
    const el = board.current;
    const still = (e: TouchEvent) => {
      if (live.current) e.preventDefault();
    };
    el?.addEventListener("touchmove", still, { passive: false });
    return () => el?.removeEventListener("touchmove", still);
  }, [board]);

  // Gone from the page mid-drag: nothing is left listening.
  useEffect(() => () => stop.current?.(), []);

  const press = useCallback(
    (event: React.PointerEvent<HTMLElement>, card: Card) => {
      if (event.button !== 0 || !event.isPrimary || stop.current) return;
      const el = event.currentTarget;
      const box = el.getBoundingClientRect();
      const start = { x: event.clientX, y: event.clientY };
      const grip = { x: start.x - box.left, y: start.y - box.top };
      const at = { ...start };
      const touch = event.pointerType === "touch";
      const { pointerId } = event;
      dragged.current = false;
      let frame = 0;
      let hold: ReturnType<typeof setTimeout> | undefined;
      let over: HTMLElement | null = null;

      const show = (next: Drag) => {
        live.current = next;
        setDrag(next);
      };

      const look = () => {
        const now = live.current;
        if (!now) return;
        const under = document.elementsFromPoint(at.x, at.y);
        const outside = latest.current.canLeave
          ? (under.map((n) => n.closest<HTMLElement>("[data-project-drop]")).find(Boolean) ?? null)
          : null;
        // Beside the pointer over a project, whose name it would cover.
        const x = outside ? at.x + 14 : at.x - grip.x;
        ghost.current?.style.setProperty("transform", `translate3d(${x}px, ${at.y - grip.y}px, 0)`);
        if (outside !== over) {
          over?.removeAttribute("data-over");
          outside?.setAttribute("data-over", "");
          over = outside;
        }
        const place = outside ? null : placeAt(board.current, card._id, at);
        const project = outside?.dataset.projectDrop ?? null;
        if (place?.column !== now.place?.column || place?.index !== now.place?.index || project !== now.project) {
          show({ ...now, place, project });
        }
      };

      const tick = () => {
        scrollAtEdges(board.current, at);
        look();
        frame = requestAnimationFrame(tick);
      };

      const begin = () => {
        dragged.current = true;
        show({ card, width: box.width, place: null, project: null });
        document.body.style.setProperty("cursor", "grabbing");
        window.getSelection()?.removeAllRanges();
        frame = requestAnimationFrame(tick);
      };

      const finish = (drop: boolean) => {
        clearTimeout(hold);
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("blur", cancel);
        window.removeEventListener("contextmenu", noMenu);
        document.body.style.removeProperty("cursor");
        over?.removeAttribute("data-over");
        stop.current = null;
        const last = live.current;
        live.current = null;
        if (!last) return;
        setDrag(null);
        // Over by the time the next press starts; the click of this one comes first.
        setTimeout(() => (dragged.current = false), 0);
        if (drop && (last.place || last.project)) latest.current.onDrop(last);
      };

      const move = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        at.x = e.clientX;
        at.y = e.clientY;
        if (live.current) return;
        const far = Math.hypot(at.x - start.x, at.y - start.y);
        if (touch) {
          // A finger that moves first is scrolling.
          if (far > MOVE_PX * 2) finish(false);
        } else if (far > MOVE_PX) begin();
      };
      const up = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        look();
        finish(true);
      };
      const cancel = () => finish(false);
      const key = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !live.current) return;
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      };
      const noMenu = (e: Event) => {
        if (touch) e.preventDefault();
      };

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      window.addEventListener("blur", cancel);
      window.addEventListener("contextmenu", noMenu);
      if (touch) hold = setTimeout(begin, HOLD_MS);
      stop.current = () => finish(false);
    },
    [board],
  );

  /** Whether the click now arriving is the end of a drag. */
  const wasDrag = useCallback(() => dragged.current, []);

  return { drag, ghost, press, wasDrag };
}

/** The lane under a point, and the place in it, the dragged card left out. */
function placeAt(board: HTMLElement | null, cardId: string, at: { x: number; y: number }): Place | null {
  if (!board) return null;
  const area = board.getBoundingClientRect();
  if (at.x < area.left || at.x > area.right || at.y < area.top || at.y > area.bottom) return null;
  for (const lane of board.querySelectorAll<HTMLElement>("[data-lane]")) {
    const box = lane.getBoundingClientRect();
    if (at.x < box.left || at.x > box.right) continue;
    const middles = [...lane.querySelectorAll<HTMLElement>("[data-card]")]
      .filter((el) => el.dataset.card !== cardId)
      .map((el) => {
        const { top, height } = el.getBoundingClientRect();
        return top + height / 2;
      });
    return { column: lane.dataset.lane as BoardColumn, index: indexAt(middles, at.y) };
  }
  return null;
}

function scrollAtEdges(board: HTMLElement | null, at: { x: number; y: number }) {
  if (!board) return;
  const area = board.getBoundingClientRect();
  if (at.y < area.top || at.y > area.bottom || at.x < area.left - EDGE_PX) return;
  if (at.x < area.left + EDGE_PX) board.scrollLeft -= SCROLL_PX;
  else if (at.x > area.right - EDGE_PX) board.scrollLeft += SCROLL_PX;
  for (const list of board.querySelectorAll<HTMLElement>("[data-lane-list]")) {
    const box = list.getBoundingClientRect();
    if (at.x < box.left || at.x > box.right) continue;
    if (at.y < box.top + EDGE_PX) list.scrollTop -= SCROLL_PX;
    else if (at.y > box.bottom - EDGE_PX) list.scrollTop += SCROLL_PX;
  }
}
