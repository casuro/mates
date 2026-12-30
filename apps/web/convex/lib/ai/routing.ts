import type { CatalogModel } from "./catalog";

// Choosing a model per task rather than per mate.
//
// A mate set to the router (CASURO_AUTO) does not name a model; each turn
// picks one, weighing what the work needs against what it costs. Two
// numbers make that comparable across providers, and both are measured
// rather than declared: an intelligence index from artificialanalysis.ai,
// and the price of one turn.
//
// "Cost per task" is ours, not theirs: their API publishes prices per
// million tokens, which cannot be compared to a score. One turn of a mate
// is the unit that matters here, so prices are converted through a fixed
// profile of what a turn actually costs us. Fixed on purpose - a profile
// that moved with usage would make two models' costs incomparable.

/**
 * One mate turn, in tokens. A browser snapshot plus the conversation so far
 * dominates the input; the reply and its tool calls are the output. Taken
 * from the mate agent's own traffic, and deliberately a round number: it
 * ranks models, it does not bill anyone.
 */
export const TASK_PROFILE = { inputTokens: 12_000, outputTokens: 800 } as const;

export function costPerTask(price1mInput: number, price1mOutput: number): number {
  return (
    (price1mInput * TASK_PROFILE.inputTokens) / 1_000_000 +
    (price1mOutput * TASK_PROFILE.outputTokens) / 1_000_000
  );
}

/** The wrapper model a mate selects to get this behaviour. */
export const CASURO_AUTO = "casuro/auto";

export interface RoutingCandidate {
  id: string;
  label: string;
  /** 0-60ish; higher is more capable. */
  intelligence: number;
  /** USD for one turn, from costPerTask above. */
  costPerTask: number;
  capabilities: CatalogModel["capabilities"];
  tier: CatalogModel["tier"];
}

/**
 * Every measured model, cheapest first. Jev is given the whole catalog
 * rather than a pre-thinned ladder: a shortlist decided in advance which
 * models could ever be the answer, which is the router's job, not ours.
 * Cheapest first so the order carries no suggestion of rank.
 */
export function routingOrder(candidates: RoutingCandidate[]): RoutingCandidate[] {
  return [...candidates].sort((a, b) => a.costPerTask - b.costPerTask);
}
