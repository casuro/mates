import { ConvexReactClient } from "convex/react";
import { anyApi } from "convex/server";
import type { api as webApi } from "../../../web/convex/_generated/api";
import { env } from "./env";

export type { Doc, Id } from "../../../web/convex/_generated/dataModel";

// The web app's Convex functions, typed from its generated API. Only the
// types cross into apps/web (they are erased at build, so the bundle never
// leaves this folder); at run time a function reference is just its name,
// which is all the generated api object is there too.
export const api = anyApi as unknown as typeof webApi;

export const convex = new ConvexReactClient(env.convexUrl, { unsavedChangesWarning: false });
