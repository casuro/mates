import type { BoardColumn } from "@/lib/project-board";

// The colours of a board's lanes, all from the brand's
// tokens.

/** A lane: its top edge, its faint tint, and the ink of its icon. */
export const LANE_TONE: Record<BoardColumn, { edge: string; tint: string; icon: string }> = {
  todo: { edge: "bg-casuro-dark/25", tint: "bg-casuro-dark/[0.035]", icon: "text-casuro-dark/55" },
  in_progress: { edge: "bg-casuro-blue", tint: "bg-casuro-blue/[0.06]", icon: "text-casuro-blue" },
  in_review: { edge: "bg-casuro-yellow", tint: "bg-casuro-yellow/[0.07]", icon: "text-casuro-yellow" },
  done: { edge: "bg-casuro-green", tint: "bg-casuro-green/[0.06]", icon: "text-casuro-green" },
};
