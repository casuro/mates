import { screenFor } from "@/lib/deep-links";

/** Asked by the router for every link that opens the app. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return screenFor(path);
}
