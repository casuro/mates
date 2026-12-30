import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "./glue";
import { baseModelId } from "./hosts";
import { DECIDER, routeModel, type RoutingCandidate } from "./router";

// Casuro Auto for any agent.
//
// The router id names no model (convex/lib/ai/routing.ts). A mate was the
// first to run on it; the app builder can now too. Each turn the seed carries the pool Casuro allows
// for the surface, the agent asks Jev once (router.ts), runs the turn on
// the answer, and bills the question beside the turn it decided.

export const ROUTER_ID = "casuro/auto";

export function isRouter(model: string | null | undefined): boolean {
  return model === ROUTER_ID;
}

// The model Casuro Auto last picked for each instance, so the cost
// observer can mark the turns that run on it as routed (convex/lib/ai
// autoSavings.ts). In memory: after a restart, turns that keep a decision
// made before it go unmarked until the next decision, which undercounts
// what Auto saved rather than inventing any.
const lastRoutes = new Map<string, string>();


/** Whether this instance's turn on `model` runs on what the router picked for it. */
export function isRoutedTurn(instanceId: string, model: string | null | undefined): boolean {
  const picked = lastRoutes.get(instanceId);
  return !!picked && !!model && baseModelId(model) === picked;
}

/** The instance is not on Casuro Auto now: its turns are its own pick, whatever model they run on. */
export function forgetRoute(instanceId: string): void {
  lastRoutes.delete(instanceId);
}

/** The model for one turn: the routed one where the choice is the router, the pin otherwise. */
export function resolveTurnModel(
  configured: string | null | undefined,
  routed: string | null,
  fallback: string,
): string {
  if (isRouter(configured)) return routed ?? fallback;
  return configured ?? fallback;
}

/**
 * Ask the router which model should take this turn, log the answer, and
 * put the question on the bill. Never throws: the router itself falls
 * back to the strongest candidate, and a failed bill is not the turn's
 * problem.
 */
export async function routeTurn(options: {
  /** The flue instance id; Convex resolves who pays from it (convex/ai/flueCosts.ts). */
  instanceId: string;
  /** Which of the instance's agents this is for, as the cost recorder labels them. */
  agent: string;
  task: string;
  hasImages?: boolean;
  candidates: RoutingCandidate[];
  log?: { info: (message: string, data?: Record<string, unknown>) => void };
}): Promise<string> {
  const decision = await routeModel({
    task: options.task,
    candidates: options.candidates,
    hasImages: options.hasImages,
  });
  options.log?.info("Routed this turn", {
    model: decision.model,
    reason: decision.reason,
    confidence: decision.confidence,
    ms: decision.ms,
  });
  console.log(
    `[router] ${options.agent}@${options.instanceId} -> ${decision.model} (${decision.reason}` +
      (decision.confidence === undefined ? "" : ` ${decision.confidence.toFixed(2)}`) +
      `, ${decision.ms}ms) for: ${options.task.slice(0, 60).replace(/\n/g, " ")}`,
  );
  lastRoutes.set(options.instanceId, baseModelId(decision.model));
  if (decision.queried) {
    void convexClient()
      .mutation(anyApi.ai.flueCosts.recordRouting, {
        secret: glueSecret(),
        instanceId: options.instanceId,
        agent: options.agent,
        // Each routing call is its own billable call; a retried turn asks
        // Jev again, so the key is per-call, not per-turn.
        turnId: crypto.randomUUID(),
        model: DECIDER,
        costUsd: decision.cost,
      })
      .catch(() => undefined);
  }
  return decision.model;
}
