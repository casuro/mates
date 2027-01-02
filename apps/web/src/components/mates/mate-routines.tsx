"use client";

import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Pause, Play, X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { errorMessage } from "@/components/apps/logic";
import { cn } from "@/lib/utils";
import { NowPlaying } from "@/components/kokonutui/liquid-glass-card";

// The mate's routines beside its screen: what it does on a schedule, with a
// pause/resume toggle and a delete. Routines are made in chat (the mate's
// schedule_routine tool); this is where the owner sees and stops them.

function describeSchedule(s: Doc<"mateRoutines">["schedule"]): string {
  if (s.kind === "interval") {
    if (s.minutes % 60 === 0) {
      const h = s.minutes / 60;
      return h === 1 ? "Every hour" : `Every ${h} hours`;
    }
    return `Every ${s.minutes} min`;
  }
  const t = new Date(Date.UTC(2000, 0, 1, s.hour, s.minute)).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${!s.on ? "Daily" : s.on === "weekday" ? "Weekdays" : `${s.on[0].toUpperCase()}${s.on.slice(1)}s`} at ${t}`;
}

function describeNext(at: number): string {
  const diff = at - Date.now();
  if (diff < 60_000) return "any moment now";
  if (diff < 60 * 60_000) return `in ${Math.round(diff / 60_000)} min`;
  const d = new Date(at);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (sameDay) return `today at ${time}`;
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} at ${time}`;
}

export function MateRoutines({ mateId, mateName, title = true }: { mateId: Id<"mates">; mateName: string; title?: boolean }) {
  const routines = useQuery(api.mates.routines.list, { mateId });
  const setStatus = useMutation(api.mates.routines.setStatus);
  const remove = useMutation(api.mates.routines.remove);

  const toggle = async (routine: Doc<"mateRoutines">) => {
    try {
      await setStatus({
        routineId: routine._id,
        status: routine.status === "active" ? "paused" : "active",
      });
    } catch (e) {
      toast.error(errorMessage(e, "Could not update"));
    }
  };

  return (
    <section>
      {title && <h2 className="mb-2 text-base font-medium text-muted-foreground">Routines</h2>}
      {routines === undefined && (
        <div className="space-y-2">
          <div className="h-10 animate-pulse rounded-lg bg-muted/60" />
        </div>
      )}
      {routines && routines.length === 0 && (
        // Nothing scheduled yet: something to look at (Kokonut UI's music
        // card, without its glass edge shadow) and what a routine is.
        <div className="flex flex-col items-center pt-6 text-center">
          <NowPlaying
            className="shadow-none"
            autoPlay
            accent="var(--color-casuro-green)"
            tracks={[
              { title: "Morning brief", artist: mateName, duration: 192, artwork: 0 },
              { title: "Inbox sweep", artist: mateName, duration: 167, artwork: 1 },
              { title: "Friday wrap-up", artist: mateName, duration: 245, artwork: 2 },
            ]}
          />
          <p className="mt-6 max-w-xs text-sm leading-relaxed text-muted-foreground/70">
            Ask {mateName} to do something every morning, or every few hours, and it shows up here.
          </p>
        </div>
      )}
      {routines && routines.length > 0 && (
        <RoutineList
          routines={routines}
          onToggle={(routine) => void toggle(routine)}
          onRemove={(routine) => void remove({ routineId: routine._id })}
        />
      )}
    </section>
  );
}

type Shown = Pick<Doc<"mateRoutines">, "_id" | "title" | "prompt" | "schedule" | "status" | "nextRunAt" | "lastError">;

export function RoutineList<R extends Shown>({ routines, onToggle, onRemove }: { routines: R[]; onToggle: (routine: R) => void; onRemove: (routine: R) => void }) {
  return (
    <ul className="space-y-1">
      {routines.map((routine) => {
        const paused = routine.status === "paused";
        return (
          <li
            key={routine._id}
            className="group flex items-start gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-muted/50"
          >
            <button
              type="button"
              onClick={() => onToggle(routine)}
              title={paused ? "Resume" : "Pause"}
              aria-label={paused ? `Resume ${routine.title}` : `Pause ${routine.title}`}
              className={cn(
                "mt-0.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors",
                paused
                  ? "border-border text-muted-foreground hover:border-casuro-dark hover:text-casuro-dark"
                  : "border-casuro-green/40 text-casuro-green hover:bg-casuro-green/10"
              )}
            >
              {paused ? (
                <Play weight="fill" className="size-3" />
              ) : (
                <Pause weight="fill" className="size-3" />
              )}
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] leading-snug text-foreground">{routine.title}</p>
              <p className="text-sm text-muted-foreground">
                {paused ? (
                  `Paused · ${describeSchedule(routine.schedule)}`
                ) : (
                  <>
                    {describeSchedule(routine.schedule)}
                    <span className="text-muted-foreground/50"> · </span>
                    next {describeNext(routine.nextRunAt)}
                  </>
                )}
                {routine.lastError && (
                  <span className="block text-xs text-destructive">
                    Last run did not go out: {routine.lastError}
                  </span>
                )}
              </p>
              {/* Whoever resumes it should know what it does. */}
              {paused && <p className="mt-1 max-h-40 overflow-y-auto text-sm break-words whitespace-pre-wrap text-foreground/80">{routine.prompt}</p>}
            </div>
            <button
              type="button"
              onClick={() => onRemove(routine)}
              title="Delete routine"
              aria-label={`Delete ${routine.title}`}
              className="mt-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground/60 opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
            >
              <X className="size-3.5" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
