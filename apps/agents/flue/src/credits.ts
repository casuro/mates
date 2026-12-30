// How this server says a cost in credits. The credit itself is defined in
// the web app (apps/web/convex/billing/creditUnit.ts MICROS_PER_CREDIT),
// which this app cannot import, so the one number is repeated here and
// tests/credit-unit.test.mjs holds the two together. Nothing here charges
// anyone: Convex counts from the dollars a tool reports.

/** USD per credit. */
export const USD_PER_CREDIT = 0.01;

/**
 * A dollar amount as a number of credits, written as the web app writes
 * them: whole, with thousands separators, and "<1" for something above
 * nothing and under one credit.
 */
export function creditsOf(usd: number): string {
  // Rounded before dividing so 0.07 / 0.01 is 7, not 7.000000000000001.
  const credits = Math.round(usd * 1_000_000) / Math.round(USD_PER_CREDIT * 1_000_000);
  if (credits > 0 && credits < 1) return "<1";
  return Math.round(credits).toLocaleString("en-US");
}
