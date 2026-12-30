import { ConvexHttpClient } from "convex/browser";

// Shared plumbing for every agent's Convex glue calls (mates, the app
// builder). Tool code runs in the Flue host, never inside a
// sandbox, so this is the only place that touches these credentials.

export function convexClient(): ConvexHttpClient {
  // Trailing slashes are fatal: ConvexHttpClient appends "/api/query" to the
  // address as given, and "https://host//api/query" 404s with an empty body,
  // so every glue call fails with no usable error text.
  const url = process.env.CONVEX_URL?.replace(/\/+$/, "");
  if (!url) throw new Error("CONVEX_URL is not configured");
  return new ConvexHttpClient(url);
}

// Shared secret the glue mutations in Convex check (convex/lib/flueAgentSecret.ts).
// EVAL_AGENT_SECRET and BUILDER_SECRET are the legacy names.
export function glueSecret(): string {
  const secret =
    process.env.FLUE_AGENT_SECRET ??
    process.env.EVAL_AGENT_SECRET ??
    process.env.BUILDER_SECRET ??
    "";
  if (!secret) throw new Error("FLUE_AGENT_SECRET is not configured");
  return secret;
}
