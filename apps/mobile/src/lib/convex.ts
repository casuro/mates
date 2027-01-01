import { ConvexReactClient } from "convex/react";
import { anyApi } from "convex/server";
import type { api as webApi } from "../../../web/convex/_generated/api";

export type { Doc, Id } from "../../../web/convex/_generated/dataModel";

// The web app's Convex functions, typed from its generated API. Only the
// types cross into apps/web (they are erased at build, so the bundle never
// leaves this folder); at run time a function reference is just its name,
// which is all the generated api object is there too.
export const api = anyApi as unknown as typeof webApi;

// One client for the place the phone is connected to, made with the screens
// behind the sign-in and closed with them (convex-provider.tsx).
let current: ConvexReactClient | null = null;

export function openConvex(url: string): ConvexReactClient {
  current = new ConvexReactClient(url, { unsavedChangesWarning: false });
  return current;
}
export function closeConvex(client: ConvexReactClient): void {
  if (current === client) current = null;
  void client.close().catch(() => undefined);
}

/** For what is asked outside the screens; null while nobody is signed in. */
export const currentConvex = (): ConvexReactClient | null => current;
