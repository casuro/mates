import { v } from "convex/values";
import { internalAction } from "../_generated/server";

/** Scheduled when a membership is made or changes. Nobody is told here. */
export const sendMembershipAlert = internalAction({
  args: { membershipId: v.id("memberships") },
  handler: async (): Promise<void> => {},
});

/** Something whoever runs this should look at, written to the logs. */
export const sendStaffAlert = internalAction({
  args: { text: v.string() },
  handler: async (_ctx, { text }): Promise<void> => {
    // eslint-disable-next-line no-console -- the log is where the alert goes
    console.error(`[alert] ${text}`);
  },
});
