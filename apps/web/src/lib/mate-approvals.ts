// Where a request waiting on a mate's owner is shown: above the prompt
// while that mate's chat is open, and in the sidebar everywhere else, so
// it is on the screen once.

/** The requests of the mate whose chat this is. */
export function approvalsHere<T extends { mateId: string }>(requests: readonly T[] | undefined, mateId: string): T[] {
  return (requests ?? []).filter((request) => request.mateId === mateId);
}

/** The requests the sidebar still has to tell of, on the page at `pathname`. */
export function approvalsElsewhere<T extends { mateId: string }>(requests: readonly T[] | undefined, pathname: string): T[] {
  return (requests ?? []).filter((request) => pathname !== `/mates/${request.mateId}`);
}

/** What the owner answers with. "always" is for a task to an outside agent: this one is sent, and later ones without asking. */
export type Answer = "approved" | "always" | "denied";

/** An answer as `mates.approvals.decide` takes it. */
export function decisionOf(answer: Answer): { decision: "approved" | "denied"; always?: true } {
  return answer === "always" ? { decision: "approved", always: true } : { decision: answer };
}
