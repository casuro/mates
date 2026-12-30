import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { turnedAway } from "@/lib/gate";
import { movedSettingsPath } from "@/lib/settings-pages";

export default clerkMiddleware(async (auth, req) => {
  const { pathname } = req.nextUrl;

  const away = await turnedAway(auth, req);
  if (away) return away;

  // 0) Home is the Mates page, served at the app root (app/(home)/page.tsx).
  // Its old address, /mates, still arrives from bookmarks and old links, so
  // it is sent on with its query string.
  //
  // This must stay a plain HTTP redirect here, at the edge, and NOT become a
  // render-time redirect() in a page: in production that crashes the whole
  // app with React error #310. Next's App Router throws when it processes a
  // render-phase redirect together with the client-only <Authenticated>
  // provider that wraps the root layout, and the error is thrown above every
  // app error boundary so the user gets the raw "Application error" page.
  if (pathname === "/mates") {
    const home = req.nextUrl.clone();
    home.pathname = "/";
    return NextResponse.redirect(home);
  }

  // 0b) Admin became Settings. Old addresses still
  // arrive from bookmarks, emails and Stripe, so each is sent to the page
  // it became with its query kept; Organization's old `tab` picked a page
  // and is dropped. A plain redirect at the edge, for the reason above.
  const moved = movedSettingsPath(pathname, req.nextUrl.searchParams.get("tab"));
  if (moved) {
    const target = req.nextUrl.clone();
    target.pathname = moved;
    if (pathname.startsWith("/admin/general")) target.searchParams.delete("tab");
    return NextResponse.redirect(target);
  }

  // Skip API routes from org redirects to avoid breaking fetches
  if (pathname.startsWith("/api")) {
    return NextResponse.next();
  }

  // 2) Bypass auth-related and static paths quickly
  if (
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/auth/organization") ||
    pathname.startsWith("/auth/invitation") ||
    pathname.startsWith("/org/create")
  ) {
    return NextResponse.next();
  }

  // 2b) Grace period right after activation to avoid redirect loop
  // Client sets a short-lived cookie when switching organization
  const activationCookie = req.cookies.get("org_recently_activated");
  if (activationCookie?.value === "1") {
    return NextResponse.next();
  }

  // Always allow navigation; account authorization is enforced server-side in
  // Convex from the selected account (core/organizations/utils.getSelectedAccount).
  return NextResponse.next();
});

export const config = {
  matcher: [
    // Everything but Next.js's own files, the health check, a file at the root
    // (an icon, robots.txt) and the folders of public/. By folder, not by
    // ending: /mates/x.css is a page, and would pass for a file.
    "/((?!_next/|health$|[^/]+\\.[a-z0-9]+$|(?:agents|images|plugins|providers|textures)/).*)",
  ],
};
