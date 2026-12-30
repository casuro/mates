import { ConvexError, v } from "convex/values";
import { query } from "../_generated/server";
import type { Id } from "../_generated/dataModel";

// Apps is behind a flag:
// MICRO_APPS_ORGS names the organizations that have it, comma-separated, or
// "*" for all. Unset means off everywhere, so a deployment that never heard
// of Apps exposes none of it.

export function microAppsEnabled(organizationId: Id<"organizations">): boolean {
  const raw = process.env.MICRO_APPS_ORGS?.trim();
  if (!raw) return false;
  if (raw === "*") return true;
  return raw
    .split(",")
    .map((s) => s.trim())
    .includes(organizationId);
}

/** Throws the error every public function in microApps/ answers with when the flag is off. */
export function requireMicroApps(organizationId: Id<"organizations">): void {
  if (!microAppsEnabled(organizationId)) throw new ConvexError("Apps is not enabled");
}

/** Whether the web app shows the Apps section for this account. */
export const enabled = query({
  args: { organizationId: v.id("organizations") },
  handler: async (_ctx, { organizationId }) => microAppsEnabled(organizationId),
});
