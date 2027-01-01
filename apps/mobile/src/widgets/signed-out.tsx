import { useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { useConnection } from "@/lib/connection";
import { clearSnapshot } from "./store";

/**
 * Draws nothing. Clears the widgets when the sign-in is over without the
 * phone having left the place, as when it was ended on the web: also when
 * that is found out as the app starts.
 */
export function WidgetsSignedOut() {
  const { loaded, connection } = useConnection();
  const auth = useAuth();
  // A Mac has no sign-in.
  const nobody = loaded && connection?.kind !== "mac" && auth.loaded && !auth.person;
  useEffect(() => {
    if (nobody) clearSnapshot();
  }, [nobody]);
  return null;
}
