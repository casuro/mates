import { useEffect, useRef, useState, type ReactNode } from "react";
import { ConvexProviderWithAuth, type ConvexReactClient } from "convex/react";
import { useConvexSignIn } from "./auth";
import { closeConvex, openConvex } from "./convex";
import { env } from "./env";

/** Convex of the place the phone is connected to, as the person signed in there, for as long as the screens under it are up. */
export function ConvexHere({ children }: { children: ReactNode }) {
  const [client] = useState<ConvexReactClient>(() => openConvex(env.convexUrl));
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (closing.current) clearTimeout(closing.current);
    // After the screens have let go of it, and not when this effect only runs again (Fast Refresh).
    return () => {
      closing.current = setTimeout(() => closeConvex(client), 0);
    };
  }, [client]);
  return (
    <ConvexProviderWithAuth client={client} useAuth={useConvexSignIn}>
      {children}
    </ConvexProviderWithAuth>
  );
}
