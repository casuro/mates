import { v } from "convex/values";

// The verdicts of apps/agents/flue src/sandboxes/bot-check.ts classify(), shared
// by the browserOutcomes table and the mutation that writes it.

export const browserOutcome = v.union(
  v.literal("ok"),
  v.literal("challenge"),
  v.literal("block"),
  v.literal("error"),
);

export const botVendor = v.union(
  v.literal("cloudflare"),
  v.literal("aws"),
  v.literal("datadome"),
  v.literal("human"),
  v.literal("akamai"),
  v.literal("arkose"),
  v.literal("recaptcha"),
  v.literal("hcaptcha"),
  v.literal("other"),
);
