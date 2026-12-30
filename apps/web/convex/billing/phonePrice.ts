import type { Doc } from "../_generated/dataModel";

// What a mate's phone number and its calls cost the owner. Here that is
// nothing on top of the carrier: the ledger holds what each provider
// charged, and no price is added. An edition that sells numbers replaces
// this file (EDITIONS.md). Kept free of server imports, for the pages.

/** The price of a number a month, or 0 when none is asked. */
export const PHONE_NUMBER_USD_MONTHLY: number = 0;
/** The price of a minute of talk in credits, or 0 when none is asked. */
export const PHONE_CREDITS_PER_MINUTE: number = 0;

/** What a price per minute adds to the providers' own cost. */
export function callPriceTopUpMicros(_seconds: number, _providerMicros: number): number {
  return 0;
}

/** The part of the carrier's charge the host keeps off the organization's bill. */
export function carrierOverPriceMicros(_seconds: number, _carrierMicros: number, _providerMicros: number): number {
  return 0;
}

/** Whether an organization may have a number for a mate, and why not. */
export function phoneEligibility(_org: Doc<"organizations">): { ok: true } | { ok: false; reason: string } {
  return { ok: true };
}

/** What phoneCharges.ts needs to know of who pays. */
export type PhonePayer = null;
export const phonePayer = (_org: Doc<"organizations">): PhonePayer => null;

/** What a number is billed on, or null when it is on nothing. */
export const phoneBill = (_line: Doc<"matePhoneNumbers">): string | null => null;
/** The fields to clear on a number's row once it is billed no more. */
export const PHONE_BILL_ENDED = {};
/** Until when a billed number is paid for, and keeps answering after it is switched off. */
export const phonePaidUntil = (_org: Doc<"organizations">): number | null => null;

/** What the admins are told was charged for a new number, or null. */
export const phoneChargeNote = (_org: Doc<"organizations"> | null, _line: Doc<"matePhoneNumbers">): string | null => null;

/** What is said of money when a number is asked for or cannot be had. */
export const PHONE_WORDS = {
  notSold: "Phone numbers cannot be bought right now. Try again later.",
  settling: "The number is taking longer than usual to set up. It will be ready here in a few minutes, or you can pick another.",
  noneLeft: "No number could be set up in that area code right now. Try another area code.",
  /** Added to the email to an owner whose number could not be set up. */
  undone: "",
  /** Added to the email that asks an admin for a number. */
  asked: "",
};
