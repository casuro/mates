import { accountOptionalPath } from "./account-selection";

type EmailReason = "ok" | "free" | "invalid" | "disposable";

/**
 * What the first-run check does for a signed-in person. Everybody starts
 * with an organization: someone with none, signing in with an address that
 * may make one, is given their own ("create"). A throwaway or missing
 * address is sent to the organization page, which says why not ("refuse").
 * Somebody invited is asked first whether they join ("invited"): an invitation
 * is accepted by them, never by signing in. Somebody whose every seat an
 * admin switched off is told so ("off"): there is nothing to open for them,
 * and they are not given an organization of their own instead.
 */
export function onboardingAction(input: {
  pathname: string;
  emailReason: EmailReason;
  selectedAccountValid: boolean;
  /** An active seat somewhere. */
  hasAccount: boolean;
  /** Seats they took, all of them switched off. */
  switchedOff: boolean;
  invited: boolean;
}): "continue" | "invited" | "off" | "create" | "refuse" {
  if (accountOptionalPath(input.pathname) || input.selectedAccountValid || input.hasAccount) {
    return "continue";
  }
  if (input.invited) return "invited";
  if (input.switchedOff) return "off";
  return input.emailReason === "ok" || input.emailReason === "free" ? "create" : "refuse";
}
