import { httpRouter } from "convex/server";
import { registerClerkWebhookRoutes } from "./integrations/webhooks/clerkWebhook";
import { registerStripeWebhookRoutes } from "./billing/webhook";
import { registerMicroAppRoutes } from "./microApps/http";
import { registerMacAiRoutes } from "./mates/mac";

const http = httpRouter();

registerClerkWebhookRoutes(http);
registerStripeWebhookRoutes(http);
registerMicroAppRoutes(http);
registerMacAiRoutes(http);

export default http;
