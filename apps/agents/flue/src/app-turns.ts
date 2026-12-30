import { observe } from "@flue/runtime";
import { anyApi } from "convex/server";
import { assistantText } from "./channels/relay";
import { convexClient, glueSecret } from "./glue";
import { endTurn, takeRefusal } from "./turn-hold";

// Tells Convex how each reply of an app's builder ended, with its last
// words, so a mate that asked for the work hears of it (convex/microApps/mateAsks.ts decides whether one is waiting, and says
// nothing otherwise). Watched here rather than in the agent's finish hook,
// which runs only when a reply ends by itself: a mate has to hear of a
// build that failed too.

// Flue names an agent after its function (agents/micro-app-builder.ts); tests/mate-apps-flue.test.mjs holds the two together.
export const BUILDER = "MicroAppBuilder";

/** The last thing the builder said in the reply under way, per session. */
const said = new Map<string, string>();
/** The message a session's reply goes on in once it ends: its look at the preview. */
const continuing = new Map<string, string>();
/** The message each session's reply under way started from. */
const running = new Map<string, string>();
/** Reports go one after another per session: what one says changes what the next one means. */
const reports = new Map<string, Promise<void>>();

/** The reply that is ending is not the end of the work: the message it just sent itself is. */
export function builderContinues(sessionId: string, submissionId: string): void {
  continuing.set(sessionId, submissionId);
}

interface Ending {
  submissionId: string;
  outcome: "completed" | "failed" | "aborted";
  said: string;
  continuesAs?: string;
}

const TRIES = 3;

async function report(sessionId: string, end: Ending): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await convexClient().mutation(anyApi.microApps.forMates.turnEnded, { secret: glueSecret(), sessionId, ...end });
      return;
    } catch (error) {
      if (attempt >= TRIES) {
        console.error(`ALERT [apps] ${sessionId} a mate may not have been told its build ended:`, error instanceof Error ? error.message : error);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

interface BuilderEvent {
  type?: string;
  agentName?: string;
  instanceId?: string;
  submissionId?: string;
  taskId?: string;
  message?: unknown;
  outcome?: "completed" | "failed" | "aborted";
  error?: { message?: string };
}

/** Exported for its tests. Returns the report it queued, if any. */
export function onBuilderEvent(e: BuilderEvent): Promise<void> | null {
  const sessionId = e.instanceId;
  // A sub-agent's messages (taskId) are not the builder's reply.
  if (!sessionId || e.taskId || e.agentName !== BUILDER) return null;
  if (e.type === "submission_running") {
    if (e.submissionId) running.set(sessionId, e.submissionId);
    said.delete(sessionId);
    continuing.delete(sessionId);
    return null;
  }
  if (e.type === "message_end") {
    const text = assistantText(e.message);
    if (text) said.set(sessionId, text);
    return null;
  }
  if (e.type !== "submission_settled" || !e.submissionId) return null;
  // Every message taken into one reply ends with it, each with its own
  // event, so what the reply said is kept until the next one starts.
  const outcome = e.outcome ?? "completed";
  const next = outcome === "completed" ? continuing.get(sessionId) : undefined;
  // However the reply ended, the app is free for the next builder. Only
  // then: a message that was waiting, or that joined, can settle while the
  // reply goes on.
  if ((running.get(sessionId) ?? e.submissionId) === e.submissionId) {
    running.delete(sessionId);
    void endTurn(sessionId, { continues: Boolean(next && next !== e.submissionId) });
  }
  const end: Ending = {
    submissionId: e.submissionId,
    outcome,
    said: outcome === "failed" ? (takeRefusal(sessionId) ?? e.error?.message ?? "") : (said.get(sessionId) ?? ""),
    ...(next && next !== e.submissionId ? { continuesAs: next } : {}),
  };
  const queued = (reports.get(sessionId) ?? Promise.resolve()).then(() => report(sessionId, end));
  reports.set(sessionId, queued);
  void queued.then(() => {
    if (reports.get(sessionId) === queued) reports.delete(sessionId);
  });
  return queued;
}

observe((event) => void onBuilderEvent(event as unknown as BuilderEvent));
