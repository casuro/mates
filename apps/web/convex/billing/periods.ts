import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** Called as an organization is made or its plan changes. There are no billing periods here. */
export async function ensureOrganizationPeriod(
  _ctx: MutationCtx,
  _org: Doc<"organizations">,
  _previous: unknown,
  _now: number,
): Promise<void> {}

/** Called as an organization is being deleted, before its row goes. There is no billing to end here. */
export async function endBillingOf(_ctx: MutationCtx, _org: Doc<"organizations">): Promise<void> {}
