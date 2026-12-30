import type { CatalogModel } from "./catalog";

// Which models this edition offers (EDITIONS.md). The web app and Convex both
// read this file, so what it imports is types.

/**
 * Whether there is a model router: Auto-mate and Casuro Auto. It is the hosted
 * product's own and weighs scores only that keeps, so here nothing offers it,
 * and what an app or a mate brought along with it saved runs on DEFAULT_MODEL.
 */
export const OFFERS_ROUTER: boolean = false;

/**
 * Whether everything OpenRouter serves that can use tools is on from the
 * start, rather than the catalog alone. Settings > Models switches a model off.
 */
export const OFFERS_ALL_MODELS: boolean = true;

/** Whether anyone may read the list of models without signing in. */
export const PUBLIC_MODELS: boolean = false;

/** The model a mate runs on when nobody has chosen one. It has to be in the catalog or in EDITION_MODELS. */
export const DEFAULT_MODEL = "anthropic/claude-sonnet-5.6";

/** What this edition's catalog holds besides the shared one, read 2026-12-29. */
export const EDITION_MODELS: CatalogModel[] = [
  {
    id: "anthropic/claude-sonnet-5.6",
    label: "Claude Sonnet 5.6",
    provider: "anthropic",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    costPer1MInput: 2,
    costPer1MOutput: 10,
  },
];
