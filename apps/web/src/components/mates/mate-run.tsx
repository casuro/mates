"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { makeAssistantDataUI } from "@assistant-ui/react";
import { CaretRight } from "@phosphor-icons/react/ssr";
import { ThinkingOrb } from "thinking-orbs";
import AIAgentLanes from "@/components/kokonutui/ai-agent-lanes";
import type { RunPartData } from "@/components/agent-thread/agent-thread";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { lanesForTurn, runFacts, type RunStep } from "@/lib/run-lanes";
import { cn } from "@/lib/utils";

// A reply's research, drawn as lanes: the mate on
// the first lane, each helper it launched on its own, every search and
// page read a bar on the run's clock. Live while the mate works, with the
// playhead on the run's own time; once done it folds to a line (how long,
// how many helpers, searches and pages) that opens to a short replay.
//
// The reply names its tool calls (the `data-run` part the projection
// makes); what each one was and when it ran comes from the steps the Flue
// app recorded, which the chat reads and hands down here.

export interface RunSteps {
  steps: readonly RunStep[];
  /** Who the lead is: the mate's name. */
  leadName: string;
  /**
   * What the run and the agents on it are called, where they are not a
   * mate's research and its helpers (the app builder's team).
   */
  words?: RunWords;
  /**
   * The run sits under its lead's header, as part of that message (the app
   * builder's chat): no room of its own above and below, and its line
   * starts where the message's text does.
   */
  dense?: boolean;
}

export interface RunWords {
  /** The run's title on its folded line. */
  title: string;
  /** One of the agents the lead launched, and several. */
  one: string;
  many: string;
  /** Over a finished run's replay. */
  replay: string;
}

const RESEARCH: RunWords = { title: "Research", one: "helper", many: "helpers", replay: "How this answer was researched" };

export const RunStepsContext = createContext<RunSteps>({ steps: [], leadName: "Lead" });

/** A finished run replays in about this many seconds, however long it took. */
const REPLAY_SECONDS = 12;

export const MateRunUI = makeAssistantDataUI<RunPartData>({
  name: "run",
  render: function MateRun({ data }) {
    const { steps, leadName, words = RESEARCH, dense } = useContext(RunStepsContext);
    // The clock for steps still running: it ticks only while the reply does.
    const [clock, setClock] = useState(() => Date.now());
    useEffect(() => {
      if (!data.running) return;
      const id = window.setInterval(() => setClock(Date.now()), 1000);
      return () => window.clearInterval(id);
    }, [data.running]);
    const [opened, setOpened] = useState(false);

    const run = lanesForTurn(steps, data, clock, leadName);
    const helpers = data.taskCallIds.length;
    // Launched, and its steps not read yet: a line holds the place.
    if (!run) {
      return data.running ? (
        <div className="my-2 flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <ThinkingOrb state="working" size={20} className="shrink-0" aria-hidden />
          <ShimmerText>{`Briefing ${helpers} ${helpers === 1 ? words.one : words.many}…`}</ShimmerText>
        </div>
      ) : null;
    }
    const live = data.running;
    const open = live || opened;
    return (
      <div className={dense ? "-mx-2 my-0.5" : "my-3"}>
        <button
          type="button"
          onClick={() => setOpened((o) => !o)}
          // Nothing to fold while it runs: the lanes are the point.
          disabled={live}
          aria-expanded={open}
          className={cn(
            "flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors",
            !live && "cursor-pointer hover:bg-casuro-muted hover:text-casuro-dark",
          )}
        >
          {live ? (
            <ThinkingOrb state="searching" size={20} className="shrink-0" aria-hidden />
          ) : (
            <CaretRight className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} weight="bold" />
          )}
          <span className="shrink-0 font-medium text-casuro-dark">{words.title}</span>
          <span className="min-w-0 truncate tabular-nums">{runFacts(run, live, words)}</span>
        </button>
        {open && (
          <AIAgentLanes
            className="mt-1.5 max-w-none"
            lanes={run.lanes}
            liveNow={live ? run.elapsed : undefined}
            replaySeconds={REPLAY_SECONDS}
            task={live ? `${leadName} and ${helpers} ${helpers === 1 ? words.one : words.many}` : words.replay}
          />
        )}
      </div>
    );
  },
});
