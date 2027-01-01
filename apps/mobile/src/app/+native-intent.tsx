import { screenFor } from "@/lib/deep-links";
import { askForMate } from "@/widgets/links";

/** Asked by the router for every link that opens the app. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  // A mate's chat is opened by the screens of the place the phone is connected to. An app that is open stays where it is until then.
  if (askForMate(path)) return initial ? "/" : null;
  return screenFor(path);
}
