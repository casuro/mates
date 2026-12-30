import { v, type Infer } from "convex/values";
import { PRODUCT_NAME } from "./product";

// The kinds of outside agent (docs/mcp-server.md, "Outside agents") and
// everything the server does differently for each, in one table: nothing
// else asks which kind an agent is.

export const outsideKind = v.union(v.literal("grok_bot"), v.literal("muse"), v.literal("dots"));
export type OutsideKind = Infer<typeof outsideKind>;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** An agent woken by one POST to an address its owner copied from it. */
interface WebhookWake {
  by: "webhook";
  /** The only host a ring may go to, so a saved address cannot reach anything else. */
  host: string;
  /** What its owner reads when the address is another. */
  wrongAddress: string;
  /** The same for a key that cannot be one. */
  wrongKey: string;
}

/** One that signs in as its owner, with no code of ours, and asks itself to be called (mates/dots.ts). */
interface SubscriptionWake {
  by: "subscription";
}

interface KindPolicy {
  defaultName: string;
  /** Null when nothing wakes it: it looks for tasks on a schedule of its own. */
  wake: WebhookWake | SubscriptionWake | null;
  /** Not claimed after this long: failed. */
  unclaimedMs: number;
  /** Claimed and not finished after this long: failed. */
  unfinishedMs: number;
  /** What its owner can do when nobody claimed a task. */
  unclaimedHint?: string;
}

export const OUTSIDE_KINDS: Record<OutsideKind, KindPolicy> = {
  grok_bot: {
    defaultName: "Grok Bot",
    wake: {
      by: "webhook",
      // xAI's docs (docs.grok.com/grok-bot/routine-triggers) do not name the
      // host; this is the one the published third-party examples show.
      host: "api2.cursor.sh",
      wrongAddress: "This is not a Grok Bot address. Copy the one next to POST to.",
      wrongKey: "This key does not look right. Copy it again from the routine.",
    },
    unclaimedMs: 5 * MINUTE,
    unfinishedMs: 30 * MINUTE,
  },
  muse: {
    defaultName: "Muse",
    wake: null,
    unclaimedMs: 24 * HOUR,
    unfinishedMs: 60 * MINUTE,
    unclaimedHint: "Check that its schedule is still on.",
  },
  dots: {
    defaultName: "Dots",
    wake: { by: "subscription" },
    unclaimedMs: 30 * MINUTE,
    unfinishedMs: 60 * MINUTE,
    unclaimedHint: `Ask your dot to watch ${PRODUCT_NAME} for tasks.`,
  },
};

/** An address this kind may be woken at, normalised, or null: https, its usual port, no credentials, and the kind's host. */
export function wakeUrlOf(kind: OutsideKind, text: string): string | null {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const { wake } = OUTSIDE_KINDS[kind];
  return wake?.by === "webhook" && url.hostname === wake.host ? url.href : null;
}

/** Whether it signs in as its owner instead of with a code of ours, so there is one per organization and no code to show. */
export const signsIn = (kind: OutsideKind): boolean => OUTSIDE_KINDS[kind].wake?.by === "subscription";

/** A limit as a sentence says it: "5 minutes", "24 hours". */
export function spellMs(ms: number): string {
  return ms > HOUR ? `${ms / HOUR} hours` : `${ms / MINUTE} minutes`;
}
