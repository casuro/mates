import { useEffect } from "react";

// The chats on the screen of this window, for electron/presence.cjs, which knows whether the window is in front.

const shown = new Map<string, number>();
let last = "", waiting = false;
function tell() {
  if (waiting) return;
  waiting = true;
  // One chat gives way to another in the same moment: told once, when both have happened.
  queueMicrotask(() => {
    waiting = false;
    const ids = [...shown.keys()], now = ids.join(" ");
    if (now === last) return;
    last = now;
    void window.api.inView(ids).catch(() => {});
  });
}

/** `mateId`'s chat is on the screen while the component is there and `is` holds. */
export function useInView(mateId: string, is: boolean) {
  useEffect(() => {
    if (!is) return;
    shown.set(mateId, (shown.get(mateId) ?? 0) + 1); tell();
    return () => { const left = shown.get(mateId)! - 1; if (left) shown.set(mateId, left); else shown.delete(mateId); tell(); };
  }, [mateId, is]);
}
