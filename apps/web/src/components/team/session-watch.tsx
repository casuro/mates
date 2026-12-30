"use client";

import { useEffect } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useReloadSession } from "@/lib/owner-sign-in/client";

/** Shows the sign-in on every open page the moment its session is over: removed, signed out elsewhere, or another password. */
export function SessionWatch() {
  const reload = useReloadSession();
  const over = useQuery(api.team.server.here) === false;
  useEffect(() => {
    // Asked again when the answer was already on its way before the session ended.
    if (over) reload().then((good) => good && reload()).catch(() => window.location.reload());
  }, [over, reload]);
  return null;
}
