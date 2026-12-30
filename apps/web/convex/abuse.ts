import type { Value } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

// Who may open an account here. This edition has no accounts: whoever knows
// the server's password is its one owner (ownerSession.ts), so nothing is
// refused. An edition with sign-up decides it here (EDITIONS.md).

/** Called before any organization is made, whichever way it is asked for (core/organizations/main.ts insertOrganization). */
export async function beforeFirstOrganization(_ctx: MutationCtx, _creator: Doc<"users">): Promise<void> {}

/** What createOrganization is given besides, as validators of its arguments: kept on the organization's row. */
export const newOrganizationArgs = {};

/**
 * Why this person may not make an organization, or null: one they name
 * themselves ("named"), or the one everybody is given at sign-up ("own").
 */
export function organizationRefused(_user: Doc<"users">, _which: "named" | "own"): Value | null {
  return null;
}
