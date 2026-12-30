import { v } from "convex/values";
import { mutation } from "../_generated/server";

/** Called when a person reaches the end of the product tour. Nothing is kept of it here (EDITIONS.md). */
export const completeTour = mutation({
  args: { organizationId: v.id("organizations") },
  handler: async (): Promise<number> => 0,
});
