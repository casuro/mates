import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";

/** Called by the ledger as a call that ran on Auto settles. Nothing is compared here. */
export async function recordAutoSavings(_ctx: Pick<MutationCtx, "db">, _row: Doc<"aiCostEvents">): Promise<void> {}
