import type { BoardColumn } from "./board";

/** `color`: the lane's top edge, mark and tint. */
export const LANES: Record<BoardColumn, { name: string; color: string }> = {
  todo: { name: "To do", color: "var(--muted-foreground)" },
  in_progress: { name: "In progress", color: "var(--color-casuro-blue)" },
  in_review: { name: "In review", color: "var(--color-casuro-yellow)" },
  done: { name: "Done", color: "var(--color-casuro-green)" },
};

/** How far a card is, as a ring that fills. */
export function LaneMark({ column, size = 14 }: { column: BoardColumn; size?: number }) {
  const part = { todo: 0, in_progress: 0.5, in_review: 0.75, done: 1 }[column], round = 2 * Math.PI * 2.25;
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0" style={{ color: LANES[column].color }}>
      <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" fill={part === 1 ? "currentColor" : "none"} />
      {part === 1 ? <path d="m4.5 7.2 1.8 1.8 3.3-3.7" stroke="var(--background)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        : part > 0 && <circle cx="7" cy="7" r="2.25" stroke="currentColor" strokeWidth="4.5" strokeDasharray={`${part * round} ${round}`} transform="rotate(-90 7 7)" />}
    </svg>
  );
}
