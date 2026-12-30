import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

// The moments a person's first steps are noticed. Nothing is paid for them
// here; an edition with rewards replaces this file (EDITIONS.md).

type Db = Pick<MutationCtx, "db" | "scheduler">;

export async function completeMission(
  _ctx: Db,
  _args: { userId: Id<"users">; organizationId: Id<"organizations">; mission: string; unit?: string; pay?: boolean },
): Promise<number> {
  return 0;
}

/** A mate's turn settled for this person (lib/ai/costLedger.ts). */
export async function onMateTurnSettled(
  _ctx: Db,
  _event: Pick<Doc<"aiCostEvents">, "organizationId" | "userId" | "subjectType" | "siteKey">,
): Promise<void> {}

/** A plugin's sign-in completed (mates/pluginConnections.ts). */
export async function onPluginConnected(
  _ctx: Db,
  _args: { userId: Id<"users">; organizationId: Id<"organizations">; pluginId: string },
): Promise<void> {}
