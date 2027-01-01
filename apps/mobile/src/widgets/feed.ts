import { useEffect } from "react";
import { AppState } from "react-native";
import type { Place, Source } from "./snapshot";
import { clearSnapshot, keptSnapshot, writeSnapshot } from "./store";

// Keeps the widgets' snapshot up with what the app shows. Nobody looks at a
// widget while the app is open, so changes are gathered; what counts is what
// is there when the person leaves.

/** Changes that come together are written together. */
const TOGETHER_MS = 2_000;
/** Back in the app, what it holds is from before it was put away, and a push may have told the widgets more since. */
const CATCH_UP_MS = 10_000;

/** `mates` null: not known, or not known to be true now. What the widgets show stays then, unless it is of another account. */
export function useWidgetFeed(place: Place, account: string, mates: readonly Source[] | null): void {
  useEffect(() => {
    const kept = keptSnapshot();
    if (kept && (kept.account !== account || kept.place !== place)) clearSnapshot();
  }, [place, account]);

  useEffect(() => {
    if (!mates) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = () => {
      clearTimeout(timer);
      timer = undefined;
      writeSnapshot({ place, account, mates });
    };
    const later = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(write, ms);
    };
    later(TOGETHER_MS);
    let away = false;
    let caughtUp = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") away = true;
      if (state === "active") {
        if (!away) return;
        away = false;
        caughtUp = false;
        later(CATCH_UP_MS);
      } else if (timer === undefined || caughtUp) {
        // Written again on the way out: how long "Working" holds counts from here.
        write();
      } else clearTimeout(timer);
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [place, account, mates]);
}
