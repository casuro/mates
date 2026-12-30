import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type SignupEvent = "owner_registered" | "user_registered";

/** Called from the mutation that made a membership active. No welcome mail is sent here. */
export async function scheduleSignupEvent(
  _ctx: MutationCtx,
  _membershipId: Id<"memberships">,
  _event: SignupEvent,
): Promise<void> {}
