import { ConvexError } from "convex/values";

/** What went wrong, in the server's own words where it has some. */
export function said(error: unknown, fallback: string): string {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}
