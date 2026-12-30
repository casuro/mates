import type { Doc } from "../_generated/dataModel";

// There is one plan here and it never ends. The names below are what the
// rest of the backend asks for; an edition that sells plans replaces this
// file (EDITIONS.md).

export type PlanId = "start" | "team" | "business" | "enterprise";

export interface PlanConfig {
  name: string;
  trialDays?: number;
}

const OPEN: PlanConfig = { name: "Self-hosted" };

export const PLANS: Record<PlanId, PlanConfig> = { start: OPEN, team: OPEN, business: OPEN, enterprise: OPEN };

export function getEffectivePlan(_org: Doc<"organizations">) {
  return {
    planId: "enterprise" as PlanId,
    config: OPEN,
    isTrialActive: false,
    trialDaysRemaining: 0,
    isActive: true,
  };
}

/** What a new organization's row starts with besides its name: nothing here. */
export function newOrganizationFields(_fields: object, _now: number) {
  return {};
}

/** Whether an organization still pays for something that must be cancelled before it can go. */
export function stillPays(_org: Doc<"organizations">): boolean {
  return false;
}
