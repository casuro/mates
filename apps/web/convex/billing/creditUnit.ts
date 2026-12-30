// How AI spend is counted on the pages. Everything stored is in
// micro-dollars; a credit is only how it is shown, and here it is one US
// cent of what the providers charged. Kept free of server imports, so the
// pages and the functions read the same numbers.

/** One credit in micro-dollars of provider cost: one cent. */
export const MICROS_PER_CREDIT = 10_000;

/**
 * What an organization may spend in one UTC day on web tasks, pictures
 * (ai/flueCosts.ts) and mates' own avatars (mates/avatars.ts). No ceiling here: the limits set on the providers' own
 * keys are the ones that count.
 */
export const WEB_TASK_DAILY_CREDITS = Number.POSITIVE_INFINITY;
export const IMAGE_DAILY_CREDITS = Number.POSITIVE_INFINITY;
export const AVATAR_DAILY_CREDITS = Number.POSITIVE_INFINITY;

export const creditsFromMicros = (micros: number): number => micros / MICROS_PER_CREDIT;
export const microsFromCredits = (credits: number): number => Math.round(credits * MICROS_PER_CREDIT);

/** Whole, with thousands separators; something above nothing and under one is "<1". */
export function formatCredits(credits: number): string {
  if (credits > 0 && credits < 1) return "<1";
  return Math.round(credits).toLocaleString("en-US");
}

const SHORT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

/** Where there is no room for the whole number, a chart's axis: "180k". */
export function formatCreditsShort(credits: number): string {
  if (Math.abs(credits) < 1_000) return formatCredits(credits);
  return SHORT.format(credits).replace("K", "k");
}
