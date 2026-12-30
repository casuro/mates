/**
 * Registry of every LLM call site in the backend.
 *
 * Each site has a stable dotted key, `<group>.<site>`. The group is the
 * semantic task an admin usually reasons about ("apps"); the site is one
 * individual call. Organization overrides may be stored at either level, and
 * resolution walks: site override -> group override -> the default here.
 *
 * Adding a call site means adding a row here. Nothing outside this file should
 * hardcode a model id.
 */

import type { Capability, Tier } from "./catalog";
import type { HostChoice } from "./hosts";
import { PRODUCT_NAME, PRODUCT_NAMES } from "../product";

export interface SiteDefinition {
  /** Full dotted key, e.g. "apps.builder". */
  key: string;
  /** Short human label for the admin UI. */
  label: string;
  /** What this call does, in terms an admin can act on. */
  description: string;
  /** Model used when no override applies. */
  defaultModel: string;
  /** Capabilities a model must have to serve this site. */
  requires: Capability[];
  /** Lowest tier allowed. Guards high-stakes tasks from cheap models. */
  minimumTier: Tier;
  /**
   * False for sites that run outside any organization. Overrides are rejected and ignored for these; the UI shows
   * them as fixed. Absent means true.
   */
  perOrg?: boolean;
  /**
   * "cheapest": background work nobody watches live, sent to the model's
   * cheapest host at fp8 or better (lib/ai/hosts.ts). Absent means
   * OpenRouter's default routing, which work people wait on keeps.
   */
  hosts?: HostChoice;
}

export interface GroupDefinition {
  key: string;
  label: string;
  description: string;
  /** Broad, stable category used by the cost ledger UI. */
  costCategory: string;
  /** Lowest tier allowed for a group-level override. */
  minimumTier: Tier;
  sites: SiteDefinition[];
}

export const REGISTRY: GroupDefinition[] = [
  {
    key: "generation",
    label: "Content generation",
    description:
      "Writes short content around the app: a new mate's draft and the Home greeting.",
    costCategory: "Generation",
    minimumTier: "economy",
    sites: [
      {
        key: "generation.mate_router",
        label: "Mate draft",
        description:
          "Drafts a new mate (name and instructions) from what someone typed into the Mates quick-create box, once Jev has said none of their mates fits.",
        defaultModel: "anthropic/claude-sonnet-4.6",
        requires: ["json"],
        minimumTier: "economy",
      },
      {
        key: "generation.home_greeting",
        label: "Home greeting",
        description:
          "Writes the one-line greeting above the Home prompt from the person's name, local time, mates and what is waiting on them. Runs at most once per person per part of the day, so a small fast model.",
        defaultModel: "z-ai/glm-5.3-flash",
        requires: [],
        minimumTier: "economy",
      },
    ],
  },

  {
    key: "channels",
    label: "Mate channels",
    description:
      "Checks around what a mate posts in a channel other people read. Not the model a mate itself runs on.",
    costCategory: "Mates",
    minimumTier: "economy",
    sites: [
      {
        key: "channels.output_check",
        label: "Channel output check",
        description:
          "Before a mate posts where others read, checks the message for calendar, email or file details its owner's sharing settings keep from them. Runs on every such post, so a small fast model.",
        defaultModel: "openai/gpt-4o-mini",
        requires: ["json"],
        minimumTier: "economy",
      },
      {
        key: "channels.feed_screen",
        label: "Channel feed screening",
        description:
          "For posts in a channel that ask no mate, decides which people in it would want to hear about them, from each person's short interest summary. One call per batch of posts, so a small fast model.",
        defaultModel: "openai/gpt-4o-mini",
        requires: ["json"],
        minimumTier: "economy",
        hosts: "cheapest",
      },
    ],
  },

  {
    key: "apps",
    label: "Apps",
    description:
      `Model calls made by the apps people build and launch with ${PRODUCT_NAME}, charged to the organization the app belongs to.`,
    costCategory: "Apps",
    minimumTier: "economy",
    sites: [
      {
        key: "apps.builder",
        label: "App builder",
        description:
          `Designs an app's data model with its owner, then writes the Next.js app from ${PRODUCT_NAMES} starter. Long, tool-heavy coding turns.`,
        defaultModel: "z-ai/glm-5.3-flash",
        requires: ["tools"],
        minimumTier: "economy",
      },
      {
        key: "apps.ai",
        label: "App model calls",
        description:
          "What a launched or previewed app asks of the platform's AI (ai.complete). The app may name a model the organization allows; otherwise this runs. Calls are capped per app per day.",
        defaultModel: "openai/gpt-4o-mini",
        requires: [],
        minimumTier: "economy",
      },
    ],
  },
];

const SITES_BY_KEY = new Map<string, SiteDefinition>();
const GROUPS_BY_KEY = new Map<string, GroupDefinition>();
for (const group of REGISTRY) {
  GROUPS_BY_KEY.set(group.key, group);
  for (const site of group.sites) {
    SITES_BY_KEY.set(site.key, site);
  }
}

export function getSite(key: string): SiteDefinition | undefined {
  return SITES_BY_KEY.get(key);
}

export function getGroup(key: string): GroupDefinition | undefined {
  return GROUPS_BY_KEY.get(key);
}

/** "apps.builder" -> "apps" */
export function groupKeyOf(siteKey: string): string {
  return siteKey.split(".")[0];
}

export function isGroupKey(key: string): boolean {
  return GROUPS_BY_KEY.has(key);
}

export function isSiteKey(key: string): boolean {
  return SITES_BY_KEY.has(key);
}
