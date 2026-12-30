import type { CSSProperties } from "react";
import { cn } from "../lib";
import type { Card, OutsideJob } from "../types";
import { sentWords } from "./order";
import { agentWho } from "./WhoMark";

const ORANGE = "var(--color-casuro-orange)", GREEN = "var(--going)", RED = "var(--destructive)";

/** The state of a card's work in a word or two. No tone: nothing here is for the person reading. */
function stateOf({ work, needsYou, assignee }: Pick<Card, "work" | "needsYou" | "assignee">): { word: string; tone?: string } | null {
  switch (work?.state) {
    case "waiting_ok": return { word: "Waiting for approval", tone: needsYou ? ORANGE : undefined };
    case "sent": return { word: sentWords({ assignee }) };
    case "working": return { word: "Working", tone: GREEN };
    case "needs_you": return needsYou ? { word: "Waiting for you", tone: ORANGE } : { word: "Waiting for an answer" };
    case "failed": return { word: "Failed", tone: RED };
    case "done": return { word: "Done", tone: GREEN };
    default: return null;
  }
}

/** How the work of a mate or an agent stands, as one small pill. Text beside it gives way, never the pill. */
export function StatusBadge({ card }: { card: Pick<Card, "work" | "needsYou" | "assignee"> }) {
  const state = stateOf(card);
  return state && <Badge {...state} />;
}

/** How a task an outside agent has stands, in the same words as its card on the board. */
export function JobBadge({ job }: { job: OutsideJob }) {
  const who = { assignee: agentWho(job) };
  switch (job.state) {
    case "submitted": return <StatusBadge card={{ ...who, work: { state: "sent" } }} />;
    case "working": return <StatusBadge card={{ ...who, work: { state: "working" } }} />;
    case "completed": return <StatusBadge card={{ ...who, work: { state: "done" } }} />;
    case "failed": return <StatusBadge card={{ ...who, work: { state: "failed" } }} />;
    case "rejected": return <Badge word="Declined" tone={ORANGE} />;
    case "canceled": return <Badge word="Canceled" />;
    default: return null; // of a server newer than this app
  }
}

function Badge(state: { word: string; tone?: string }) {
  return (
    <span style={state.tone ? { "--tone": state.tone } as CSSProperties : undefined}
      className={cn("inline-block h-[18px] shrink-0 rounded-[6px] px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap", state.tone
        ? "bg-[color-mix(in_srgb,var(--tone)_14%,transparent)] text-[light-dark(color-mix(in_srgb,var(--tone)_55%,#10121a),color-mix(in_srgb,var(--tone)_75%,white))] dark:bg-[color-mix(in_srgb,var(--tone)_20%,transparent)]"
        : "bg-casuro-muted text-muted-foreground")}>{state.word}</span>
  );
}
