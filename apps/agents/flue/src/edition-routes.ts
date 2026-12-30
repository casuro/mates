import type { Hono } from "hono";

/** Routes only this edition's server has, registered by app.ts. The community edition has none (EDITIONS.md). */
export function registerEditionRoutes(_app: Hono): void {}
