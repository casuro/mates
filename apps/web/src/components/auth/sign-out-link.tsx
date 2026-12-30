"use client";

import { SignOutButton } from "@clerk/nextjs";
import { QUIET } from "@/components/auth/auth-frame";
import { setCurrentOrgIdCookie } from "@/lib/org-cookie";

/** Signing out, from a page of the organization step. */
export function SignOutLink({ redirectUrl = "/" }: { redirectUrl?: string }) {
  return (
    <SignOutButton signOutOptions={{ redirectUrl }}>
      <button type="button" onClick={() => setCurrentOrgIdCookie(null)} className={QUIET}>
        Sign out
      </button>
    </SignOutButton>
  );
}
