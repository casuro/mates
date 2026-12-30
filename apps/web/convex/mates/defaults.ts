import { AGENT_COLORS } from "../lib/agentLooks";
import { DEFAULT_MODEL, OFFERS_ROUTER } from "../lib/ai/editionModels";

// The mate everyone starts with. Made for a person the moment they join an
// organization (core/users/memberships.ts, core/users/main.ts), and once
// for everyone who joined before it existed (migrations/backfillDefaultMates).
// The brief doubles as the example in the mate dialog, so what a new person
// sees there is the mate they already have.

export const EXECUTIVE_ASSISTANT = {
  name: "Executive Assistant",
  instructions:
    "You are my executive assistant. Every morning, brief me on my calendar and anything urgent in my inbox. Book meetings when I ask and keep them short. Find events and things worth going to in the city.",
  // The router: everyday asks land on a cheap model, the hard ones on a
  // strong one, without the person choosing. With no
  // router, the default model.
  model: OFFERS_ROUTER ? "casuro/auto" : DEFAULT_MODEL,
  thinkingLevel: "low",
  // No colour here: it gets a random one like any new mate (randomMateColor).
  /** Plugins added with it, so its brief works from day one. */
  // Nothing by default: Google Calendar and Gmail are browser skills, not
  // connections, and the catalog offers only what an owner can connect.
  plugins: [],
} as const;

// The model a mate runs on when its owner has not chosen one.
export const DEFAULT_MATE_MODEL = DEFAULT_MODEL;

/**
 * What a mate may do without asking its owner first, the most careful
 * first: "ask" asks before anything others see or that is hard to undo,
 * "edits" does drafts, forms and files by itself, "auto" asks only before
 * paying, deleting and giving access, "full" never asks for a go-ahead.
 * What each means to the mate: apps/agents/flue/src/mate-approval.ts.
 */
export const APPROVAL_MODES = ["ask", "edits", "auto", "full"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];
export const DEFAULT_APPROVAL: ApprovalMode = "ask";
export const isApprovalMode = (value: string): value is ApprovalMode => (APPROVAL_MODES as readonly string[]).includes(value);

// The colours a mate can wear: the agents' palette (lib/agentLooks).
export const MATE_COLORS = AGENT_COLORS;

/** A colour for a new mate, so no two people's mates all look alike. */
export function randomMateColor(): string {
  return MATE_COLORS[Math.floor(Math.random() * MATE_COLORS.length)];
}
