// Dragging a card, after Orca's board (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): a copy of it goes with the
// pointer, and a line shows where it would land.
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Card } from "../types";
import type { BoardColumn } from "./board";

/** `at`: its place among the lane's cards as shown. */
export type Landing = { column: BoardColumn; at: number };
const FAR = 5, EDGE = 48;

/**
 * `onLane` puts the card at its landing. A press that moves less than a few pixels stays a press. Lanes carry `data-lane`, cards `data-card`,
 * and what scrolls sideways `data-lanes`.
 */
export function useCardDrag(onLane: (card: Card, to: Landing) => void) {
  const [now, setNow] = useState<{ id: string; to: Landing | null } | null>(null), dragged = useRef(false);

  const start = (card: Card) => (e: ReactPointerEvent<HTMLElement>) => {
    dragged.current = false;
    if (e.button !== 0) return;
    const source = e.currentTarget, from = { x: e.clientX, y: e.clientY }, box = source.getBoundingClientRect(), pointer = e.pointerId;
    let copy: HTMLElement | null = null, to: Landing | null = null, at = from, frame = 0;

    const look = () => {
      const lane = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>("[data-lane]");
      let next: Landing | null = null;
      if (lane) {
        const cards = [...lane.querySelectorAll<HTMLElement>("[data-card]")], i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return at.y < r.top + r.height / 2; });
        next = { column: lane.dataset.lane as BoardColumn, at: i < 0 ? cards.length : i };
      }
      if (next?.column !== to?.column || next?.at !== to?.at) { to = next; setNow({ id: card._id, to }); }
    };
    /** Near an edge, what is under the pointer scrolls. */
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      const under = document.elementFromPoint(at.x, at.y), lanes = under?.closest<HTMLElement>("[data-lanes]"), list = under?.closest<HTMLElement>("[data-lane]")?.querySelector<HTMLElement>("[data-list]");
      const by = (p: number, low: number, high: number) => (p < low + EDGE ? -8 : p > high - EDGE ? 8 : 0);
      if (lanes) { const r = lanes.getBoundingClientRect(); lanes.scrollLeft += by(at.x, r.left, r.right); }
      if (list) { const r = list.getBoundingClientRect(); list.scrollTop += by(at.y, r.top, r.bottom); }
      look();
    };
    const move = (m: PointerEvent) => {
      if (m.pointerId !== pointer) return;
      at = { x: m.clientX, y: m.clientY };
      if (!copy) {
        if (Math.hypot(at.x - from.x, at.y - from.y) < FAR) return;
        dragged.current = true;
        copy = source.cloneNode(true) as HTMLElement;
        copy.removeAttribute("data-card"); copy.setAttribute("aria-hidden", "true"); copy.inert = true;
        Object.assign(copy.style, { position: "fixed", left: "0", top: "0", width: `${box.width}px`, zIndex: "50", pointerEvents: "none", opacity: "0.88", boxShadow: "var(--shadow-floating)" });
        document.body.append(copy);
        document.documentElement.style.cursor = "grabbing";
        setNow({ id: card._id, to: null });
        frame = requestAnimationFrame(scroll);
      }
      copy.style.transform = `translate(${box.left + at.x - from.x}px, ${box.top + at.y - from.y}px) rotate(1deg)`;
    };
    const end = (drop: boolean) => {
      cancelAnimationFrame(frame);
      for (const [name, fn] of heard) window.removeEventListener(name, fn as EventListener, true);
      document.documentElement.style.cursor = "";
      if (!copy) return;
      setTimeout(() => { dragged.current = false; }); // after the click that may follow
      look();
      copy.remove();
      setNow(null);
      if (drop && to) onLane(card, to);
    };
    const key = (k: KeyboardEvent) => { if (k.key === "Escape" && copy) { k.preventDefault(); k.stopPropagation(); end(false); } };
    const heard = [["pointermove", move], ["pointerup", () => end(true)], ["pointercancel", () => end(false)], ["blur", (b: FocusEvent) => { if ((b.target as unknown) === window) end(false); }], ["keydown", key]] as const;
    for (const [name, fn] of heard) window.addEventListener(name, fn as EventListener, true);
  };

  /** Whether the click that has just come was the end of a drag. */
  return { now, start, wasDrag: () => dragged.current };
}
