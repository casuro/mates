"use client";

import {
  ConvexReactClient,
  Authenticated,
  Unauthenticated,
} from "convex/react";
import { ReactNode, useEffect, useState } from "react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { ClerkProvider, useAuth } from "@clerk/nextjs";
import { dark } from "@clerk/ui/themes";
import { useTheme } from "next-themes";
import { AppLoader } from "./ui/loaders/app-loader";
import { AuthenticatedWrapper } from "./authenticated-wrapper";
import { OrgCookieManager } from "./auth/OrgCookieManager";
import { SignInScreen } from "./auth/sign-in-screen";
import { usePathname, useSearchParams } from "next/navigation";
import { AnalyticsProvider } from "./analytics-provider";
import { returnTo } from "@/lib/return-to";
const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!);

function UnauthenticatedSignIn() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams?.toString();
  const currentPath =
    query && query.length > 0 ? `${pathname}?${query}` : pathname || "/";
  const fullPath = returnTo(searchParams)
    ?? (pathname === "/sign-in" || pathname?.startsWith("/sign-up") ? "/" : currentPath);
  // Use current path (with query) as redirect target after successful sign-in
  return <SignInScreen redirectTo={fullPath} joining={pathname?.startsWith("/sign-up")} />;
}

function AppContent({ children }: { children: ReactNode }) {
  const [loaderDone, setLoaderDone] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const pathname = usePathname() || "/";

  // Public routes: no Clerk gate. Convex still wraps the tree; the
  // functions these pages call don't require auth. /r/<code> is
  // a referral link, opened by someone who has not signed up yet.
  // /sign-in/sso-callback is where Google and Apple return to: Clerk
  // finishes the sign-in there, before there is a session to gate on.
  // /changelog is what is new in Mates for Mac.
  if (
    pathname.startsWith("/r/") ||
    /^\/changelog(?:\/|$)/.test(pathname) ||
    pathname.startsWith("/sign-in/sso-callback") ||
    // What an invitation and a new-password link open.
    pathname.startsWith("/join/") ||
    pathname.startsWith("/new-password/") ||
    // A lesson somebody shared by link, for whoever has it.
    pathname.startsWith("/lesson/") ||
    // The same of a mate. What its Add leads to is behind the sign-in.
    /^\/mate\/[^/]+\/?$/.test(pathname) ||
    // Screens with stand-in data, in development only (app/dev).
    (process.env.NODE_ENV === "development" && pathname.startsWith("/dev/"))
  ) {
    return <>{children}</>;
  }

  const ready = () => setAuthReady(true);

  return (
    <>
      {/* Loader stays mounted as an overlay until it finishes its exit animation */}
      {!loaderDone && (
        <AppLoader
          ready={authReady}
          onComplete={() => setLoaderDone(true)}
        />
      )}

      {/* Content renders underneath - invisible behind the loader until it exits */}
      <Authenticated>
        <AuthReadySignal onReady={ready} />
        <AuthenticatedWrapper>{children}</AuthenticatedWrapper>
      </Authenticated>
      <Unauthenticated>
        <AuthReadySignal onReady={ready} />
        <UnauthenticatedSignIn />
      </Unauthenticated>
    </>
  );
}

/** Fires onReady once when mounted - signals that auth state has resolved */
function AuthReadySignal({ onReady }: { onReady: () => void }) {
  // Fire after commit, never during render: calling a parent's setState from
  // a render-phase initializer interrupts the in-flight render and crashes
  // the prod build with React error #310 (hooks-order violation).
  useEffect(() => {
    onReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  // Clerk draws its own sign-in and profile screens, so it is told the theme.
  const { resolvedTheme } = useTheme();
  return (
    <ClerkProvider
      publishableKey={process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY!}
      appearance={resolvedTheme === "dark" ? { theme: dark } : undefined}
    >
      <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
        <OrgCookieManager />
        <AnalyticsProvider>
          <AppContent>{children}</AppContent>
        </AnalyticsProvider>
      </ConvexProviderWithClerk>
    </ClerkProvider>
  );
}
