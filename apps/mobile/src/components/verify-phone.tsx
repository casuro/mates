// Asking a new person to verify their phone. Nothing is asked for here; an
// edition with sign-up rules of its own replaces this file (EDITIONS.md).

/** What verifying gives the signed-in person, or null while nobody asks. */
export function usePhoneAsk(): { credits: number } | null {
  return null;
}

/** The line that opens it, in the list and in a chat. */
export function VerifyPhoneEntry(_: { variant: "row" | "notice" }) {
  return null;
}
