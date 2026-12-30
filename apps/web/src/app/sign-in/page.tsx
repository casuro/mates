"use client";

import { useEffect } from "react";
import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { returnTo } from "@/lib/return-to";

// Signed-out visitors see Clerk's sign-in from the Convex client provider on
// every route, this one included. A signed-in visitor has nothing to do here,
// and goes on to where the sign-in was asked for (`return_to`).
export default function SignInPage() {
  const { isLoaded, isSignedIn } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    const to = returnTo(new URLSearchParams(window.location.search)) ?? "/";
    // A route of the server is no page for the router.
    if (to.startsWith("/api/")) window.location.replace(to);
    else router.replace(to);
  }, [isLoaded, isSignedIn, router]);
  return null;
}
