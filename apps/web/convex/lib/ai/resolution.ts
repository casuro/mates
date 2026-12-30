/**
 * Override resolution shared by the runtime client and the admin UI.
 *
 * Kept free of Convex server imports so both an action (resolving a model
 * before a call) and a query (rendering the settings page) can use the exact
 * same rules. If these two ever disagreed, the UI would show admins a model
 * that is not the one actually running.
 */

import {
  getCatalogModel,
  hasCapabilities,
  meetsMinimumTier,
  type CatalogModel,
} from "./catalog";
import { getSite, groupKeyOf, type SiteDefinition } from "./registry";

/** A stored override row, reduced to what resolution needs. */
export interface OverrideRow {
  key: string;
  model: string;
}

/** Where an effective model came from. */
export type ModelSource = "site" | "group" | "default";

export interface ResolvedModel {
  model: string;
  source: ModelSource;
  /**
   * Set when an override existed but could not be honored, e.g. a group
   * override pointing at a model that cannot satisfy this site. The UI shows
   * this so an admin is never silently ignored.
   */
  ignoredOverride?: { key: string; model: string; reason: string };
}

/**
 * Can this model serve this site? A site override must satisfy both the site's
 * capabilities and its minimum tier.
 */
export function overrideRejectionReason(
  site: Pick<SiteDefinition, "requires" | "minimumTier">,
  model: CatalogModel | undefined,
  modelId: string
): string | null {
  if (!model) return `"${modelId}" is not available to this organization`;
  if (!hasCapabilities(model, site.requires)) {
    const missing = site.requires.filter(
      (c) => !model.capabilities.includes(c)
    );
    return `${model.label} does not support ${missing.join(", ")}`;
  }
  if (!meetsMinimumTier(model, site.minimumTier)) {
    return `${model.label} is below the ${site.minimumTier} tier required here`;
  }
  return null;
}

/**
 * Resolve one site: site override, then group override, then the code default.
 *
 * A site override that fails validation should never have been stored, but is
 * ignored defensively rather than trusted. A group override that does not fit a
 * particular site is skipped for that site only, which is what makes a broad
 * "use X for all generation" safe next to a site that needs vision.
 */
export function resolveSite(
  siteKey: string,
  overrides: OverrideRow[],
  /**
   * Models this organization enabled beyond the catalog
   * (convex/lib/ai/dynamicModels.ts). Omitted, only the catalog counts,
   * which is what every caller that has no organization in hand wants.
   */
  extras?: Map<string, CatalogModel>
): ResolvedModel {
  const lookup = (id: string) => extras?.get(id) ?? getCatalogModel(id);
  const site = getSite(siteKey);
  if (!site) throw new Error(`Unknown AI site key: ${siteKey}`);

  // Org-less sites run the default everywhere; even a group override must not
  // apply, or the UI would claim a model the runtime cannot deliver.
  if (site.perOrg === false) {
    return { model: site.defaultModel, source: "default" };
  }

  const byKey = new Map(overrides.map((o) => [o.key, o.model]));

  const siteOverride = byKey.get(siteKey);
  if (siteOverride) {
    const reason = overrideRejectionReason(
      site,
      lookup(siteOverride),
      siteOverride
    );
    if (!reason) return { model: siteOverride, source: "site" };
    return {
      model: site.defaultModel,
      source: "default",
      ignoredOverride: { key: siteKey, model: siteOverride, reason },
    };
  }

  const groupOverride = byKey.get(groupKeyOf(siteKey));
  if (groupOverride) {
    const reason = overrideRejectionReason(
      site,
      lookup(groupOverride),
      groupOverride
    );
    if (!reason) return { model: groupOverride, source: "group" };
    return {
      model: site.defaultModel,
      source: "default",
      ignoredOverride: {
        key: groupKeyOf(siteKey),
        model: groupOverride,
        reason,
      },
    };
  }

  return { model: site.defaultModel, source: "default" };
}
