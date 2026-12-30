import { ConvexError } from "convex/values";

/** What the server said was wrong, in its own words, or the fallback. */
export function refusalOf(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  return fallback;
}
