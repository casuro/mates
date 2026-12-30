import type { HttpRouter } from "convex/server";

/** Where a payment provider's webhook would be registered (http.js). There is none here. */
export function registerStripeWebhookRoutes(_http: HttpRouter): void {}
