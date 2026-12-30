import { observe } from "@flue/runtime";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import { assistantText } from "./relay";
import { isRelaying as isRelayingToSlack } from "./slack";
import { isRelaying as isRelayingToTelegram } from "./telegram";

// Tells Convex when a mate's 1:1 turn ends, so the owner's phone can be
// notified (convex/mates/push.ts turnForAgent decides, and stays quiet
// while the chat is in view). One report per turn, when it settles: the
// last words the mate wrote in it, or that it failed. A turn the owner
// stopped says nothing, and neither does one already being relayed to
// Telegram or Slack, where the owner is reading it.
//
// Events carry no agent name, so the mate agent says which instances are
// 1:1 conversations of a mate (prepareMateTurn), as the builder registers
// its own with the observer; the instance id is then the mates._id.

const watched = new Set<string>();
/** The last thing the mate said in the turn under way, per instance. */
const said = new Map<string, string>();
/** Instances whose turn under way is being read on a chat channel. */
const elsewhere = new Set<string>();

/** A 1:1 turn of this mate is starting: report how it ends. */
export function watchForPush(mateId: string): void {
  watched.add(mateId);
}

observe((event) => {
  const e = event as unknown as {
    type?: string;
    instanceId?: string;
    taskId?: string;
    message?: unknown;
    outcome?: "completed" | "failed" | "aborted";
    error?: { message?: string };
  };
  const instanceId = e.instanceId;
  // A helper's messages (taskId) are not the mate's reply.
  if (!instanceId || e.taskId || !watched.has(instanceId)) return;

  if (e.type === "message_end") {
    // Asked here, not at the end: the channels forget the turn as it settles.
    if (isRelayingToTelegram(instanceId) || isRelayingToSlack(instanceId)) elsewhere.add(instanceId);
    const text = assistantText(e.message);
    if (text) said.set(instanceId, text);
    return;
  }
  if (e.type !== "submission_settled") return;

  const text = said.get(instanceId) ?? "";
  const relayed = elsewhere.has(instanceId);
  said.delete(instanceId);
  elsewhere.delete(instanceId);
  if (relayed || e.outcome === "aborted") return;
  const failed = e.outcome === "failed";
  if (!failed && !text) return;
  void convexClient()
    .mutation(anyApi.mates.push.turnForAgent, {
      secret: glueSecret(),
      mateId: instanceId,
      outcome: failed ? "failed" : "replied",
      text: failed ? (e.error?.message ?? "") : text,
    })
    .catch((error: unknown) => {
      console.warn("[push] could not report the turn", error instanceof Error ? error.message : "unknown error");
    });
});
