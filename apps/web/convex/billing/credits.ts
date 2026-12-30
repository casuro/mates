import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isSuspended, SUSPENDED_REASON } from "../lib/accountHold";

export * from "./creditUnit";

// Whether a person may run a metered call. Here the answer is always yes:
// whoever hosts this pays the providers directly, and the cost ledger
// (lib/ai/costLedger.ts) records what each call cost. Every place that
// spends asks these functions, so an edition with credits or budgets
// replaces this file and nothing else (EDITIONS.md).

type Db = Pick<MutationCtx, "db"> | Pick<QueryCtx, "db">;

/** Calls the app makes for its own pages: on the ledger, and in nobody's usage. */
export const UNMETERED_SITES: ReadonlySet<string> = new Set(["generation.home_greeting"]);
export const isMeteredSite = (siteKey: string): boolean => !UNMETERED_SITES.has(siteKey);

export interface Standing {
  /** Credits left; null is unlimited. */
  available: number | null;
  canSpend: boolean;
  blockedReason: string | null;
}

/** One person's position in an organization: unlimited, unless they are suspended. */
export async function walletStanding(ctx: Db, _org: Doc<"organizations">, userId: Id<"users">): Promise<Standing> {
  const blockedReason = isSuspended(await ctx.db.get(userId)) ? SUSPENDED_REASON : null;
  return { available: null, canSpend: blockedReason === null, blockedReason };
}

/** Why a call that can cost up to `credits` is refused, or null. */
export function coverRefusal(standing: Standing, _credits: number): string | null {
  return standing.canSpend ? null : standing.blockedReason;
}

/** Why a call priced up front may not be made, or null. An edition with credits also holds the site to a daily cap here. */
export async function heldSpendRefusal(
  ctx: Db,
  org: Doc<"organizations">,
  userId: Id<"users">,
  _call: { siteKey: string; maxMicros: number; heldMicros: number; dailyCredits: number; allowance: string },
): Promise<string | null> {
  return (await walletStanding(ctx, org, userId)).blockedReason;
}

/** Why this person may not make another metered call, or null. */
export async function spendBlockedReason(ctx: Db, organizationId: Id<"organizations">, userId: Id<"users">): Promise<string | null> {
  const org = await ctx.db.get(organizationId);
  if (!org) return "This organization is gone";
  return (await walletStanding(ctx, org, userId)).blockedReason;
}

/** Throws when this person may not make another metered call. */
export async function assertUserCanSpend(ctx: Db, organizationId: Id<"organizations">, userId: Id<"users">): Promise<void> {
  const reason = await spendBlockedReason(ctx, organizationId, userId);
  if (reason) throw new ConvexError(reason);
}

/** Called by the ledger as a row settles, with the change in its cost. Nothing is drawn down here. */
export async function meterCost(
  _ctx: Pick<MutationCtx, "db">,
  _organizationId: Id<"organizations">,
  _deltaMicros: number,
  _userId?: Id<"users">,
): Promise<void> {}

/** Whether this person already had what a first sign-in brings. */
export async function hasSignupGrant(_ctx: Pick<QueryCtx, "db">, _userId: Id<"users">): Promise<boolean> {
  return true;
}

/** Called on a person's first sign-in to an organization. */
export async function grantSignupCredits(
  _ctx: Pick<MutationCtx, "db">,
  _organizationId: Id<"organizations">,
  _userId: Id<"users">,
): Promise<boolean> {
  return false;
}
