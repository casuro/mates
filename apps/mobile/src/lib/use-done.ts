import { useCallback } from "react";
import { useRouter } from "expo-router";
import { connection } from "./connection";

/** The first screen of where the phone is connected. The root layout sends "/" on to the sign-in screen while nobody is signed in. */
const home = () => (connection()?.kind === "mac" ? "/on-mac" : "/");

/**
 * Leaves a screen that a link can open on its own (use-server, connect-mac)
 * with nothing changed: back to the one below or, with none below, home.
 */
export function useDone(): () => void {
  const router = useRouter();
  return useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(home());
  }, [router]);
}

/**
 * Leaves such a screen once it has connected the phone. Not back: the root
 * layout takes the screen of the place before away meanwhile, and with it
 * what was below this one, though the router still says it can go back.
 */
export function useArrived(): () => void {
  const router = useRouter();
  return useCallback(() => router.dismissTo(home()), [router]);
}
