import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type ProductEvent =
  | "account_created"
  | "mate_message_sent"
  | "plugin_connected"
  | "mission_completed"
  | "teammate_invited"
  | "subscription_started";
export type ProductEventProperties = Record<string, string | number | boolean | null>;

/** Called from the mutation that wrote a milestone. Nothing is sent anywhere here. */
export async function scheduleProductEvent(
  _ctx: Pick<MutationCtx, "scheduler">,
  _args: {
    userId: Id<"users">;
    accountId: Id<"organizations">;
    event: ProductEvent;
    properties?: ProductEventProperties;
  },
): Promise<void> {}

/** What is said of the organization somebody joins, besides. */
export const organizationProperties = (_org: Doc<"organizations"> | null): ProductEventProperties => ({});
