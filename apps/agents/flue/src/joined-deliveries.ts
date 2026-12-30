import { useAgentStart, useDataWriter, useDelivery, usePersistentState } from "@flue/runtime";
import * as v from "valibot";
import { liveReply } from "./observer";

// A message sent while an agent works joins its running reply at the next
// step (Flue delivers to a busy conversation at the turn boundary). Flue
// folds a whole reply into one message and lists the joined one after it,
// so a chat would show a message the agent acted on mid-run below all of
// that work, as if ignored.
//
// useJoinedDeliveries records, as each message joins, its opening and the
// tool call it followed (the observer's view of the live reply) in one
// `data-delivery` part, updated in place, and keeps the list in durable
// state so a restart mid-reply keeps it. The chat places each message after
// that call (src/components/agent-thread/agent-thread.tsx
// placeJoinedMessages, with deliveryPart "delivery").

// Enough of a message for the chat to tell which one it was.
const MARK_CHARS = 200;

const joinedSchema = v.object({
  joined: v.array(v.object({ text: v.string(), after: v.string() })),
});
type Entries = v.InferOutput<typeof joinedSchema>["joined"];
type Joined = { submissionId: string; entries: Entries };

// This process's copy of each instance's current reply: two messages joining
// at the same step run their start hooks before the durable state from the
// first is re-read.
const joinedByInstance: Map<string, Joined> = ((globalThis as {
  __casuroJoinedDeliveries?: Map<string, Joined>;
}).__casuroJoinedDeliveries ??= new Map());

/**
 * Whether the delivery now reaching the agent joined a reply already under
 * way (rather than starting one): the reply has made a tool call. Read it in
 * a start hook; per-delivery resets must skip joined messages, or a
 * correction sent mid-run would undo the run's own setup.
 */
export function joinsRunningReply(instanceId: string): boolean {
  return Boolean(liveReply(instanceId)?.lastToolCallId);
}

/** Declare in an agent's render (unconditionally, like any data writer). */
export function useJoinedDeliveries(instanceId: string): void {
  const delivery = useDelivery();
  const mark = useDataWriter("delivery", { schema: joinedSchema });
  const [stored, setStored] = usePersistentState<Joined | null>("joinedDeliveries", null);
  useAgentStart(() => {
    if (delivery.kind !== "user") return;
    const reply = liveReply(instanceId);
    // No tool call yet: this is the message that started the reply.
    if (!reply?.lastToolCallId) return;
    const known = joinedByInstance.get(instanceId);
    const earlier =
      known?.submissionId === reply.submissionId
        ? known.entries
        : stored?.submissionId === reply.submissionId
          ? stored.entries
          : [];
    const entries = [...earlier, { text: delivery.body.slice(0, MARK_CHARS), after: reply.lastToolCallId }];
    joinedByInstance.set(instanceId, { submissionId: reply.submissionId, entries });
    setStored({ submissionId: reply.submissionId, entries });
    mark({ joined: entries });
  });
}
