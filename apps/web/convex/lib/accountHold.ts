import type { Doc } from "../_generated/dataModel";

// Whether a person may be given an organization, a seat or a mate turn.

type Marks = Pick<Doc<"users">, "suspendedAt"> | null | undefined;

/** What a suspended person is told when refused an account. */
export const SIGNUP_REFUSED = "This email address cannot be used to sign up.";

/** Why a suspended person cannot spend (billing/credits.ts walletStanding). */
export const SUSPENDED_REASON = "This account is suspended";

/** Shut out by whoever runs this, by setting suspendedAt on their row. */
export const isSuspended = (user: Marks): boolean => user?.suspendedAt !== undefined && user?.suspendedAt !== null;
