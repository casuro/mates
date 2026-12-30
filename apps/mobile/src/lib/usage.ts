// What the Usage and Models pages share with the web's (apps/web/src/app/
// settings): how credits and model facts are written, and the terrain's
// shape. Read from the same files, so a number never reads two ways.

export { formatCredits } from "../../../web/convex/billing/creditUnit";
export {
  modelPrice,
  reasoningRating,
  shortModelName,
  speedRating,
  type Rating,
} from "../../../web/src/lib/mate-chat/model-facts";
export * as terrain from "../../../web/src/lib/mate-chat/terrain";

/** Dollars as the web's Saved with Auto writes them: cents, and a tenth of one under a dollar. */
export function usd(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(amount) < 1 && amount !== 0 ? 3 : 2,
  }).format(amount);
}
