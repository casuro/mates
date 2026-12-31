import { useCallback } from "react";
import { useRouter } from "expo-router";
import { connection } from "./connection";

/**
 * Leaves a screen that a link can open on its own (use-server, connect-mac):
 * back to the one below, which the root layout has swapped meanwhile if the
 * phone was connected to another place, or, with none below, to the first.
 */
export function useDone(): () => void {
  const router = useRouter();
  return useCallback(() => {
    if (router.canGoBack()) router.back();
    // The root layout sends "/" on to the sign-in screen while nobody is signed in.
    else router.replace(connection()?.kind === "mac" ? "/on-mac" : "/");
  }, [router]);
}
