// The kinds of AI spend a person sees on a bill (the KIND values in
// convex/billing/creditOps.ts), each with one Casuro brand colour, the
// same on every chart so a colour reads the same on the billing page, the
// usage page and anywhere else credits are split by kind.

/** How a number of credits is written, everywhere (convex/billing/creditUnit.ts). */
export { formatCredits, formatCreditsShort } from "../../convex/billing/creditUnit";

/** A brand token, optionally lightened towards white. */
type Paint = { token: string; tint?: number };

/**
 * Brand tokens only (globals.css): the six brand hues for the six kinds
 * seen most, a lighter tint of a brand hue for the rarer two, and the
 * ink's quiet tone for anything unnamed.
 */
const KIND_PAINT: Record<string, Paint> = {
  Mates: { token: "green" },
  Evaluations: { token: "blue" },
  Episodes: { token: "cyan" },
  Insights: { token: "yellow" },
  Candidates: { token: "orange" },
  Content: { token: "dark" },
  Research: { token: "blue", tint: 0.45 },
  Calls: { token: "orange", tint: 0.45 },
};
const OTHER: Paint = { token: "dark", tint: 0.22 };

const paintOf = (kind: string) => KIND_PAINT[kind] ?? OTHER;

/** The kind's colour as CSS, which follows the tokens wherever they go. */
export function kindColor(kind: string): string {
  const { token, tint } = paintOf(kind);
  const base = `var(--color-casuro-${token})`;
  return tint === undefined ? base : `color-mix(in srgb, ${base} ${Math.round(tint * 100)}%, white)`;
}

/** A badge in the kind's colour: a wash behind, the colour deepened for the text. */
export function kindBadgeStyle(kind: string): { backgroundColor: string; color: string } {
  const c = kindColor(kind);
  return { backgroundColor: `color-mix(in srgb, ${c} 14%, white)`, color: `color-mix(in srgb, ${c} 70%, #10121a)` };
}
