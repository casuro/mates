// Picks the providers from the Convex environment: the fake when
// MICRO_APPS_PROVIDERS=fake, else Fly.io, Neon and Tigris. Configuration is
// checked when a provider is first used, not here, so a deployment that
// only presigns bundles does not need the Fly token.

import { FakeProviders } from "./fake";
import { FlyMachines } from "./fly";
import type { HttpOptions } from "./http";
import { NeonDatabases } from "./neon";
import { TigrisFiles } from "./tigris";
import { ProviderError, type ProviderName, type Providers } from "./types";

export { ProviderError } from "./types";
export type { MachineSize, Providers } from "./types";

type Env = Record<string, string | undefined>;

// One fake per isolate, so a provisioning action that runs several steps
// sees its own earlier creates.
let sharedFake: FakeProviders | null = null;

function required(provider: ProviderName, env: Env, names: string[]): Record<string, string> {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) {
    throw new ProviderError({ provider, operation: "configure", status: 0, message: `missing ${missing.join(", ")}` });
  }
  return Object.fromEntries(names.map((n) => [n, env[n] as string]));
}

// Defers construction to the first call of any method, so a missing
// variable surfaces as a rejected ProviderError from that call. Every
// member of the three provider interfaces is an async method.
function lazy<T extends object>(make: () => T): T {
  let made: T | null = null;
  return new Proxy({} as T, {
    get(_target, prop) {
      return async (...args: unknown[]) => {
        made ??= make();
        const method = (made as Record<PropertyKey, unknown>)[prop];
        if (typeof method !== "function") throw new TypeError(`no method ${String(prop)}`);
        return (method as (...a: unknown[]) => unknown).apply(made, args);
      };
    },
  });
}

export function providersFromEnv(env: Env = process.env, options: HttpOptions = {}): Providers {
  if (env.MICRO_APPS_PROVIDERS === "fake") return (sharedFake ??= new FakeProviders());

  return {
    machines: lazy(() => {
      const c = required("fly", env, ["FLY_API_TOKEN", "FLY_ORG_SLUG", "FLY_REGION"]);
      return new FlyMachines({ apiToken: c.FLY_API_TOKEN, orgSlug: c.FLY_ORG_SLUG, region: c.FLY_REGION }, options);
    }),
    databases: lazy(() => {
      const c = required("neon", env, ["NEON_API_KEY"]);
      return new NeonDatabases({ apiKey: c.NEON_API_KEY, orgId: env.NEON_ORG_ID, region: env.NEON_REGION }, options);
    }),
    files: lazy(() => {
      // An org-wide admin key of the Tigris organization Apps uses: it makes
      // each app's buckets and their keys, and signs the platform bucket's
      // URLs. Tigris's endpoints are fixed (tigris.ts).
      const c = required("tigris", env, [
        "MICRO_APPS_TIGRIS_ACCESS_KEY_ID",
        "MICRO_APPS_TIGRIS_SECRET_ACCESS_KEY",
        "MICRO_APPS_TIGRIS_PLATFORM_BUCKET",
      ]);
      return new TigrisFiles(
        {
          accessKeyId: c.MICRO_APPS_TIGRIS_ACCESS_KEY_ID,
          secretAccessKey: c.MICRO_APPS_TIGRIS_SECRET_ACCESS_KEY,
          platformBucket: c.MICRO_APPS_TIGRIS_PLATFORM_BUCKET,
        },
        { ...options, env },
      );
    }),
  };
}
