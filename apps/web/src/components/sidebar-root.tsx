"use client";

import React from "react";
import { usePathname } from "next/navigation";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { BillingGateOverlay } from "@/components/billing-gate-overlay";
import { useAccessDeniedState } from "@/hooks/use-access-control";
import { ProductTour } from "@/components/tour/product-tour";
import { TourAutoStart } from "@/components/tour/tour-auto-start";
import { UserJotProvider } from "@/components/userjot/userjot-provider";

// The icon strip is a little narrower than the ui/sidebar default (3rem),
// so its icons sit closer to its edges; the rest of the width is the panel.
const SIDEBAR_ICON_STRIP_WIDTH = "2.75rem";
const DEFAULT_SIDEBAR_WIDTH = 272;

export function SidebarRoot({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/";
  const isAccessDenied = useAccessDeniedState();

  const parts = pathname.split(/[?#]/)[0].split("/").filter(Boolean);
  // The organization step and invitations; and the sign-in, whose return from
  // Google or Apple (/sign-in/sso-callback) shows before there is a session:
  // the app's chrome mounts its page anew as it loads, which would finish
  // the same sign-in twice.
  const isAuthRoute = parts[0] === "auth" || parts[0] === "sign-in" || parts[0] === "sign-up";
  // A referral link's page, for someone with no account yet.
  const isReferral = parts[0] === "r";
  // An invitation or a new-password link: each a page that stands alone.
  const isSignIn = parts[0] === "join" || parts[0] === "new-password";
  // A lesson or a mate somebody shared by link, which anyone who has it may read.
  const isShared = parts[0] === "lesson" || parts[0] === "mate";
  // An app's sign-in hand-off (/apps/open/<slug>): a moment's spinner on
  // the way to the app, and what a builder's preview frame shows while it
  // signs in, so never the app's own chrome.
  const isAppHandoff = parts[0] === "apps" && parts[1] === "open";
  // The brand's pattern bench is a design tool, not a product page.
  const isPatterns = parts[0] === "patterns";
  // What is new in Mates for Mac, which anyone may read.
  const isChangelog = parts[0] === "changelog";
  // Screens with stand-in data, in development only (app/dev).
  const isDev = process.env.NODE_ENV === "development" && parts[0] === "dev";

  // If access is denied, render without sidebar for full-screen experience
  if (isAccessDenied || isAuthRoute || isReferral || isSignIn || isShared || isAppHandoff || isPatterns || isChangelog || isDev) {
    return <>{children}</>;
  }

  return (
    // UserJot only wraps the app chrome: the full-screen routes returned
    // above never load the feedback widget.
    <UserJotProvider>
      <ProductTour>
        <SidebarProvider
          style={{ "--sidebar-width": `${DEFAULT_SIDEBAR_WIDTH}px`, "--sidebar-width-icon": SIDEBAR_ICON_STRIP_WIDTH } as React.CSSProperties}
        >
          <AppSidebar />
          {children}
          <BillingGateOverlay />
          <TourAutoStart />
        </SidebarProvider>
      </ProductTour>
    </UserJotProvider>
  );
}
