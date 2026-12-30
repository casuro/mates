import type { QueryCtx, MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { getCatalogModel, isRouter, type CatalogModel } from "./catalog";
import { defaultModels, readAllowedModels, toCatalogModel } from "./dynamicModels";
import { getSite } from "./registry";
import { overrideRejectionReason, resolveSite, type OverrideRow } from "./resolution";
import { registryRow, type RoutingFit } from "./routable";
import { DEFAULT_MODEL, OFFERS_ROUTER } from "./editionModels";
import { CASURO_AUTO } from "./routing";

// Which models a person may pick, and which a pick may still run on.
//
// Settings > Models decides what an organization allows
// (lib/ai/dynamicModels.ts). Everywhere a person names a model for an
// agent - a mate, an app's builder - asks the same three questions of that
// list: what to offer, whether to
// accept a choice, and what a choice made earlier runs on now that the
// list has changed. They are answered here once, so a picker never offers
// what the server would refuse.

/** The models an organization allows, by id. */
export type AllowedModels = Map<string, CatalogModel>;

/**
 * The allowed list, keyed. A session that belongs to no organization (a
 * prototype) has nobody to turn a switch for it, so it gets what every
 * organization starts with: the catalog.
 */
export async function readAllowedById(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations"> | undefined,
): Promise<AllowedModels> {
  const allowed = organizationId
    ? await readAllowedModels(ctx, organizationId)
    : defaultModels();
  return new Map(allowed.map((m) => [m.id, m]));
}

/**
 * The model a saved choice names here: the default where nothing was saved,
 * and where the router was and this edition has none.
 */
export function savedModel(model: string | undefined): string {
  return !model || (model === CASURO_AUTO && !OFFERS_ROUTER) ? DEFAULT_MODEL : model;
}

/**
 * Why this model cannot be picked for a surface, or null when it can. The
 * router is always accepted: it is a choice over the allowed list, not a
 * member of it. Anything else has to be on the list and meet what the
 * surface needs, by the same rule a registry site's override is held to.
 */
export function modelRejectionReason(
  allowed: AllowedModels,
  fit: RoutingFit,
  modelId: string,
): string | null {
  if (isRouter(modelId)) return null;
  const model = allowed.get(modelId);
  if (!model) {
    return `${getCatalogModel(modelId)?.label ?? modelId} is not enabled for this organization`;
  }
  return overrideRejectionReason(
    { requires: fit.requires ?? [], minimumTier: fit.minimumTier ?? "economy" },
    model,
    modelId,
  );
}

/**
 * The model that runs: the first of these the organization still allows
 * on this surface, in order - a pin, then what it falls back to. When
 * none is, the router, which only ever chooses among what is allowed; with
 * no router, the default model or else the first that is allowed here.
 */
export function firstRunnable(
  allowed: AllowedModels,
  fit: RoutingFit,
  models: (string | undefined)[],
): string {
  for (const id of models) {
    if (id && !modelRejectionReason(allowed, fit, id)) return id;
  }
  if (OFFERS_ROUTER) return CASURO_AUTO;
  const fits = (id: string) => !modelRejectionReason(allowed, fit, id);
  return fits(DEFAULT_MODEL) ? DEFAULT_MODEL : ([...allowed.keys()].find(fits) ?? DEFAULT_MODEL);
}

/**
 * What an agent with no model of its own runs on: its registry site as the
 * organization's overrides resolve it, then the site's own default if an
 * override points at a model since turned off, then the router if that is
 * off too. So a default is always something the organization allows.
 */
export function runnableSiteModel(
  siteKey: string,
  overrides: OverrideRow[],
  allowed: AllowedModels,
): string {
  const site = getSite(siteKey);
  if (!site) throw new Error(`Unknown AI site key: ${siteKey}`);
  return firstRunnable(allowed, site, [
    resolveSite(siteKey, overrides, allowed).model,
    site.defaultModel,
  ]);
}

/** One row of a model picker, with the provider whose mark it wears. */
export interface ModelOption {
  id: string;
  label: string;
  provider: string;
  /**
   * Chosen earlier and no longer on offer here: turned off for the
   * organization, or not what the surface needs. Listed so the picker
   * shows what was chosen rather than a blank; it cannot be chosen anew.
   */
  unavailable?: true;
  /** Listed only once it is searched for (CatalogModel `older`). */
  older?: true;
}

/**
 * What a picker offers: the router first when the surface takes one, then
 * every allowed model that fits. `current` are the models already chosen
 * there; one that is no longer on offer is still listed, named from the
 * catalog or the registry, and marked.
 */
export async function modelOptionsFor(
  ctx: QueryCtx | MutationCtx,
  allowed: AllowedModels,
  fit: RoutingFit,
  options: { router?: { label: string }; current?: string[] } = {},
): Promise<ModelOption[]> {
  const list: ModelOption[] = [];
  if (options.router && OFFERS_ROUTER) {
    list.push({ id: CASURO_AUTO, label: options.router.label, provider: "casuro" });
  }
  for (const m of allowed.values()) {
    if (modelRejectionReason(allowed, fit, m.id)) continue;
    list.push({ id: m.id, label: m.label, provider: m.provider, ...(m.older ? { older: true } : {}) });
  }
  for (const id of new Set(options.current ?? [])) {
    if (list.some((o) => o.id === id)) continue;
    const row = getCatalogModel(id) ? null : await registryRow(ctx, id);
    const known = allowed.get(id) ?? getCatalogModel(id) ?? (row ? toCatalogModel(row) : null);
    list.push({
      id,
      label: known?.label ?? id,
      provider: known?.provider ?? id.split("/")[0],
      unavailable: true,
    });
  }
  return list;
}
