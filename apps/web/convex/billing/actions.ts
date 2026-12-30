import { v } from "convex/values";
import { internalAction } from "../_generated/server";

/** The web app's own address, for links in what the backend sends. */
export function billingBaseUrl() {
  return process.env.NEXT_PUBLIC_BASE_APP_URL || "http://localhost:3000";
}

/** Scheduled whenever a seat is taken or given up. Seats are free here. */
export const syncSeatQuantity = internalAction({
  args: { organizationId: v.id("organizations") },
  handler: async (): Promise<void> => {},
});
