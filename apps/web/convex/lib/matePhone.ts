import { PHONE_CREDITS_PER_MINUTE, PHONE_NUMBER_USD_MONTHLY } from "../billing/phonePrice";

// A mate's phone number: its price, its PIN and codes, and how numbers are
// written. Kept free of server imports so the web page and the tests read the same rules.

// Set by the edition.
export { PHONE_CREDITS_PER_MINUTE, PHONE_NUMBER_USD_MONTHLY };

/** The number's price in cents on a plan billed monthly or yearly. */
export function phonePriceCents(interval: "monthly" | "yearly"): number {
  const monthly = Math.round(PHONE_NUMBER_USD_MONTHLY * 100);
  return interval === "yearly" ? monthly * 12 : monthly;
}

export const formatUsd = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

/** How long a verification code shown in Casuro stays good. */
export const VERIFICATION_TTL_MS = 10 * 60 * 1000;
/** Wrong codes before the owner has to start verification again. */
export const VERIFICATION_MAX_FAILURES = 3;
/** Wrong PINs before the line stops asking for a while. */
export const PIN_MAX_FAILURES = 5;
export const PIN_LOCK_MS = 15 * 60 * 1000;

/** Whose servers carry a number's calls: LiveKit's, or OpenAI's own SIP. */
export type CallRoute = "livekit" | "openai";

/**
 * An order for a number whose end nobody saw: the carrier may have sold it
 * to us. Whoever catches this must neither buy another nor refund, but look
 * at the carrier again later (mates/phoneActions.ts settlePurchase).
 */
export class OrderUnclear extends Error {}

const E164_US = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

/**
 * A US number as E.164, from whatever someone typed or a carrier sent:
 * "(415) 555-0100", "14155550100", "+1 415 555 0100". Null when it is not
 * a dialable US number.
 */
export function normalizeUsNumber(input: string): string | null {
  const digits = input.replace(/[^\d]/g, "");
  const e164 = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith("1") ? `+${digits}` : null;
  return e164 && E164_US.test(e164) ? e164 : null;
}

export const isAreaCode = (code: string): boolean => /^[2-9]\d{2}$/.test(code);

/** "+14155550100" -> "(415) 555-0100". */
export function formatUsNumber(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/** A six-digit code, read aloud or keyed on a phone pad. */
export function newVerificationCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(bytes[0] % 1_000_000).padStart(6, "0");
}

export function newSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const isPin = (pin: string): boolean => /^\d{4}$/.test(pin);

/** Spoken or keyed digits, without the spaces and dashes speech-to-text adds. */
export const digitsOnly = (text: string): string => text.replace(/\D/g, "");
