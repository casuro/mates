import { onItsWay, settlementReason } from "./mate-chat";
import type { MateConversation } from "./mate-conversation";

// Whether a mate is at work, and how its last turn ended, read from its
// conversation: for its chat and for a call in the car (src/car) alike.

/**
 * Busy while the newest submission is unsettled: a browser task spends its
 * time in tool calls with no text, and a reopened chat would otherwise show
 * it as idle.
 */
export function mateBusy({ messages, settlements, status, failedSends }: MateConversation): boolean {
  const last = messages[messages.length - 1];
  const unsettled = last?.submissionId !== undefined && !settlements.some((s) => s.submissionId === last.submissionId);
  return status === "submitted" || status === "streaming" || unsettled || onItsWay(messages, failedSends);
}

/** How the last turn ended when it did not finish; null when it did, or while another runs. */
export function mateFailure({ settlements }: MateConversation, busy: boolean) {
  const last = settlements[settlements.length - 1];
  return !busy && last && last.outcome !== "completed" ? { outcome: last.outcome, reason: settlementReason(last.error) } : null;
}

/** The same in words the voice of a call can say, or "". */
export function callFailure(conversation: MateConversation, busy: boolean): string {
  const failure = mateFailure(conversation, busy);
  return failure ? (failure.reason ?? `The turn ${failure.outcome === "aborted" ? "was stopped" : "failed"}`) : "";
}
