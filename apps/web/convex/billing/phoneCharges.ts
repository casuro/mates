import { v, type ObjectType } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { action, type ActionCtx } from "../_generated/server";
import type { editionPhoneNumberFields } from "../editionTables";
import type { PhonePayer } from "./phonePrice";

// The money side of a mate's phone number, as mates/phoneActions.ts asks
// for it. Here a number costs whatever the carrier bills the host, so
// nothing is charged. An edition that sells numbers replaces this file and
// phonePrice.ts (EDITIONS.md).

const NOT_SOLD = "Phone numbers are not sold here";

/** What the number's row keeps of what was agreed to (editionTables.ts). */
export type PhoneTerms = ObjectType<typeof editionPhoneNumberFields>;

/** The first step of Get a number: whether it can be paid for, and what it would cost. */
export type PaymentCheck =
  | { status: "ineligible"; reason: string }
  | { status: "no-card"; canAddCard: boolean }
  | {
      status: "ready";
      card: string | null;
      needsApproval: boolean;
      interval: "monthly" | "yearly";
      priceCents: number;
      todayCents: number | null;
      alsoDueCents: number | null;
      renewsAt: number | null;
    };

/** Nothing to pay, so whoever may have a number can have it. */
export const paymentCheck = action({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<PaymentCheck> => {
    const context = await ctx.runQuery(internal.mates.phone.enableContext, { mateId });
    if (!context) throw new Error("Not authorized");
    return { status: "ready", card: null, needsApproval: context.needsApproval, interval: "monthly", priceCents: 0, todayCents: null, alsoDueCents: null, renewsAt: null };
  },
});

/** Why no number can be sold to them now, or null. */
export async function phoneSaleRefused(_payer: PhonePayer): Promise<string | null> {
  return null;
}

/** Why members may not be let buy numbers without an admin's approval, or null. */
export async function buyingAloneRefused(_payer: PhonePayer): Promise<string | null> {
  return null;
}

/** Before a mate's place is held: what they agree to. Throws when they cannot pay. */
export async function agreePhoneTerms(_payer: PhonePayer): Promise<PhoneTerms> {
  return {};
}

/**
 * The money, once the place is held and before a number is bought. Throws
 * when it cannot be had, with the place given up. `note` is what the admins
 * are told of it.
 */
export async function chargeForPhone(
  _ctx: ActionCtx,
  _number: { numberId: Id<"matePhoneNumbers">; payer: PhonePayer; terms: PhoneTerms },
): Promise<{ bill: string | null; note?: string }> {
  return { bill: null };
}

/** Bill a number no more: what is left of the paid period is credited, or kept. */
export async function endPhoneBill(_bill: string, _unused: "credit" | "keep"): Promise<void> {}

const notSold = async (): Promise<never> => {
  throw new Error(NOT_SOLD);
};

/** A page where a card can be added. */
export const cardSetupSession = action({
  args: { mateId: v.id("mates") },
  handler: async (): Promise<{ url: string }> => await notSold(),
});

/** The Phone tab, back from adding a card. */
export const confirmCardSetup = action({
  args: { mateId: v.id("mates"), sessionId: v.string() },
  handler: async (): Promise<void> => await notSold(),
});

/** A member asking the admins to add a card. */
export const askAdminForCard = action({
  args: { mateId: v.id("mates") },
  handler: async (): Promise<{ sent: boolean }> => await notSold(),
});
