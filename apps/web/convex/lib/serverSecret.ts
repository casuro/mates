import { ConvexError } from "convex/values";

// The shared secret behind every server-to-server call into Convex: the Flue
// app (apps/agents/flue/) and the Next API routes that stream AI and record what
// it cost.
//
// One boundary, one secret. It used to be three names - FLUE_AGENT_SECRET,
// AI_COST_LEDGER_SECRET and BUILDER_SECRET - guarding the same thing, and two
// of them fell back to the third, so they were one secret wearing three hats
// and three things to keep in sync across Convex, Railway and Vercel.
//
// Set FLUE_AGENT_SECRET. EVAL_AGENT_SECRET and BUILDER_SECRET are still read
// so deployments configured under the old names keep working.
//
// What this proves is only that one of our servers is calling. It says
// nothing about which organization the caller may write for - anything that
// takes an organizationId from its arguments must check that separately,
// against the caller's own identity.
//
// The web app's own server code that sends the secret reads it through
// serverSecret below, so the sender and the checker can never disagree on
// which name counts.
export function serverSecret(): string | null {
  return process.env.FLUE_AGENT_SECRET ?? process.env.EVAL_AGENT_SECRET ?? process.env.BUILDER_SECRET ?? null;
}

/**
 * Whether two strings are equal, in time that depends only on the length
 * of what was sent, never on where the two first differ.
 */
export function sameSecret(sent: string, expected: string): boolean {
  let diff = sent.length ^ expected.length;
  for (let i = 0; i < sent.length; i++) {
    diff |= sent.charCodeAt(i) ^ expected.charCodeAt(i % expected.length);
  }
  return diff === 0;
}

export function requireServerSecret(secret: string): void {
  const expected = serverSecret();
  if (!expected || !sameSecret(secret, expected)) {
    throw new ConvexError("Invalid server secret");
  }
}
