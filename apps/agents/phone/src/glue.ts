import { ConvexHttpClient } from "convex/browser";

// Convex for the phone worker: the client, and the shared secret Convex's
// *ForAgent functions check (convex/lib/serverSecret.ts). The same two
// helpers as apps/agents/flue/src/glue.ts, kept here so the worker deploys on
// its own.

export function convexClient(): ConvexHttpClient {
  // A trailing slash makes "https://host//api/query", which 404s with no
  // useful error, so it is stripped.
  const url = process.env.CONVEX_URL?.replace(/\/+$/, "");
  if (!url) throw new Error("CONVEX_URL is not configured");
  return new ConvexHttpClient(url);
}

export function glueSecret(): string {
  const secret = process.env.FLUE_AGENT_SECRET ?? process.env.EVAL_AGENT_SECRET ?? process.env.BUILDER_SECRET ?? "";
  if (!secret) throw new Error("FLUE_AGENT_SECRET is not configured");
  return secret;
}
