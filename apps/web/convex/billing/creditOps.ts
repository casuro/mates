import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { query } from "../_generated/server";

export interface Wallet {
  userId: Id<"users">;
  isYou: boolean;
  used: number;
  /** Null is unlimited. */
  available: number | null;
  percentUsed: number;
}

/** What each member has used of an allowance. There are no allowances here (EDITIONS.md). */
export const wallets = query({
  args: { organizationId: v.id("organizations") },
  handler: async (): Promise<{ wallets: Wallet[]; period: { start: number; end: number } | null } | null> => null,
});
