import { Robot } from "@phosphor-icons/react/dist/ssr/Robot";
import type { Doc } from "../../../convex/_generated/dataModel";
import { sentLabel } from "@/lib/project-board";
import { cn } from "@/lib/utils";

// An agent outside Casuro, as every screen shows it: its picture, by its
// kind, and what a job's state is called.

type Kind = Doc<"mateOutsideAgents">["kind"];
export type JobState = Doc<"mateOutsideTasks">["state"];

/** Each kind's mark (public/agents). `ink`: one black shape, which turns light in the dark. */
const PICTURES: Partial<Record<Kind, { src: string; ink?: boolean }>> = {
  grok_bot: { src: "/agents/grok-bot.svg", ink: true },
  muse: { src: "/agents/muse.svg" },
  dots: { src: "/agents/dots.svg", ink: true },
};

const JOB_LABEL: Record<Exclude<JobState, "submitted">, string> = {
  working: "Working",
  completed: "Done",
  rejected: "Declined",
  failed: "Failed",
  canceled: "Canceled",
};

/** A job's state in words. One nobody woke for it waits until it next looks. */
export function jobLabel(state: JobState, kind: Kind | null): string {
  return state === "submitted" ? sentLabel(kind) : JOB_LABEL[state];
}

/** The agent's picture, or a plain robot for one with none. Its name is always beside it, so it says nothing itself. */
export function OutsideAgentPicture({ kind, size = 20, className }: { kind: Kind | null; size?: number; className?: string }) {
  const picture = kind ? PICTURES[kind] : undefined;
  if (!picture) return <Robot aria-hidden size={size} className={cn("shrink-0 text-casuro-dark/70", className)} />;
  // eslint-disable-next-line @next/next/no-img-element -- a tiny static SVG; next/image adds nothing here
  return <img src={picture.src} alt="" width={size} height={size} className={cn("shrink-0 object-contain", picture.ink && "dark:invert", className)} />;
}
