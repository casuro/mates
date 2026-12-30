/**
 * Whether the selected account is known yet: "organization" once the
 * server has validated the cookie (core/organizations/utils.getSelectedAccount),
 * "unknown" until then.
 */
export type AccountKind = "organization" | "unknown";

export function selectedAccountId(
  selectedAccount: { _id: string } | null,
) {
  return selectedAccount?._id ?? null;
}

export function accountOptionalPath(path: string) {
  // /apps/open/<slug> signs a person in to an app by who they are, not by
  // which account they have selected.
  return path.startsWith("/auth/") || path.startsWith("/apps/open/");
}

/** Billing is one page in Settings. */
export const BILLING_PATH = "/settings/billing";
