import { getGroup, getSite, groupKeyOf } from "./registry";

// What a ledger row's siteKey means.
//
// Most sites come from the AI registry, which exists to answer a different
// question: which model runs this task. Some work is billable without
// being registry work - a mate picks its own model, a transcription has no
// model to pick - so those sites live here instead. Keeping them out of
// the registry keeps the registry honest: everything in it is something an
// admin can point at a model.

export interface CostSite {
  label: string;
  costCategory: string;
}

/** Billable work whose model is chosen somewhere other than the registry. */
export const EXTRA_COST_SITES: Record<string, CostSite> = {
  "mates.turn": { label: "Mate turn", costCategory: "Mates" },
  "mates.route": { label: "Mate model routing", costCategory: "Mates" },
  "mates.pick": { label: "Mate picker", costCategory: "Mates" },
  "mates.desktop": { label: "Mate desktop", costCategory: "Mates" },
  "mates.web_search": { label: "Mate web search", costCategory: "Mates" },
  "mates.web_fetch": { label: "Mate web page read", costCategory: "Mates" },
  "mates.web_task": { label: "Mate web task", costCategory: "Mates" },
  "mates.generate_image": { label: "Mate picture", costCategory: "Mates" },
  "mates.avatar": { label: "Mate avatar", costCategory: "Mates" },
  "mates.voice": { label: "Mate voice call", costCategory: "Mates" },
  "mac.planner": { label: "Wingmate", costCategory: "Mates" },
  "mac.quick": { label: "Wingmate check", costCategory: "Mates" },
  "apps.voice": { label: "App builder voice call", costCategory: "Apps" },
  "mates.phone.line": { label: "Mate phone minutes", costCategory: "Mates" },
  "mates.phone.speech": { label: "Mate phone speech", costCategory: "Mates" },
  "mates.phone.model": { label: "Mate phone model", costCategory: "Mates" },
  "mates.phone.price": { label: "Mate phone minutes (price)", costCategory: "Mates" },
  "research.search": { label: "Web search", costCategory: "Research" },
};

/**
 * The label and category for a site, registry or not. Unknown keys are
 * named rather than dropped: a row nobody registered should still appear
 * on a bill, visibly unclassified.
 */
export function costSite(siteKey: string): CostSite {
  const site = getSite(siteKey);
  if (site) {
    const group = getGroup(groupKeyOf(site.key));
    return { label: site.label, costCategory: group?.costCategory ?? "Other" };
  }
  return EXTRA_COST_SITES[siteKey] ?? { label: siteKey, costCategory: "Other" };
}
