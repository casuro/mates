/** Said when there were too many wrong passwords. */
export function waitMessage(waitMs: number): string {
  const seconds = Math.ceil(waitMs / 1000);
  if (seconds < 60) return `Too many tries. Wait ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
  const minutes = Math.ceil(waitMs / 60_000);
  return `Too many tries. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

const FAILED = "That sign-in did not work. Try again.";
const REFUSED: Record<string, string> = {
  // From the web app (api/session/provider and return).
  failed: FAILED,
  denied: "The sign-in was stopped before it was done.",
  unreachable: "The sign-in provider did not answer. Try again.",
  // From convex/team/provider.ts.
  off: "People sign in another way on this server.",
  late: "That sign-in took too long. Try again.",
  invitation: "This invitation no longer works. Ask an admin for a new one.",
  unverified: "Your provider did not confirm your email. Ask an admin for an invitation link.",
  unknown: "You are not on this server. Ask an admin for an invitation.",
  taken: "Somebody with this email is here already. Ask an admin.",
};

/** Why a sign-in through the provider came back to the sign-in page, by the code in `?refused=`. */
export function refusedMessage(code: string): string {
  return Object.hasOwn(REFUSED, code) ? REFUSED[code] : FAILED;
}
