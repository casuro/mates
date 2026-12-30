import { v } from "convex/values";
import { query } from "../_generated/server";

/** A person's own invitations to share, or null where there are none to give, as here (EDITIONS.md). */
export const mine = query({
  args: { organizationId: v.id("organizations") },
  handler: async (): Promise<{ code: string } | null> => null,
});
