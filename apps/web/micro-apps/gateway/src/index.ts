// The Worker's entry. The route cache is the Cache API's default cache.

import { createGateway } from "./gateway.ts";
import type { Env } from "./types.ts";

const gateway = createGateway();

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return gateway.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
