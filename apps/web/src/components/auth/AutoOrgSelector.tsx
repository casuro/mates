"use client";

import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useUser } from "@clerk/nextjs";
import {
  getCurrentOrgIdFromCookie,
  setCurrentOrgIdCookie,
} from "@/lib/org-cookie";
import { useRouter } from "next/navigation";

/**
 * AutoOrgSelector automatically sets the organization cookie when:
 * 1. User is authenticated
 * 2. User has active organization memberships
 * 3. No organization cookie is currently set
 *
 * This prevents the "Authentication Required" error when users sign in
 * with existing org memberships.
 */
export function AutoOrgSelector({ children }: { children: React.ReactNode }) {
  const { user, isLoaded } = useUser();
  const router = useRouter();
  const [hasChecked, setHasChecked] = useState(false);

  // Get the current user from Convex
  const convexUser = useQuery(
    api.core.users.main.getUser,
    user && isLoaded ? { clerkId: user.id } : "skip"
  );

  // Get user's organizations
  const userOrgs = useQuery(
    api.core.organizations.index.listForUser,
    convexUser ? { userId: convexUser._id } : "skip"
  );

  // Get user's memberships to find active ones
  const memberships = useQuery(
    api.core.users.memberships.listMembershipsForUser,
    convexUser ? { userId: convexUser._id } : "skip"
  );

  useEffect(() => {
    const setupOrganization = async () => {
      // Wait for all data to load
      if (!isLoaded || !user || !convexUser || !userOrgs || !memberships) {
        return;
      }

      // Only run once
      if (hasChecked) {
        return;
      }

      // Check if org cookie is already set
      const existingOrgId = getCurrentOrgIdFromCookie();

      const activeMemberships = memberships.filter((m) => m.status === "active");

      if (activeMemberships.length === 0) {
        console.log("⚠️ [AutoOrgSelector] No active memberships found");
        // Clear invalid cookie if user has no organizations
        if (existingOrgId) {
          console.log("🧹 [AutoOrgSelector] Clearing invalid org cookie");
          setCurrentOrgIdCookie(null);
        }
        setHasChecked(true);
        return;
      }

      // Check if existing cookie is valid for this user
      if (existingOrgId) {
        const isValidOrg = activeMemberships.some(
          (m: any) => m.orgId === existingOrgId
        );

        if (isValidOrg) {
          console.log(
            "✅ [AutoOrgSelector] Valid org cookie found:",
            existingOrgId
          );
          setHasChecked(true);
          return;
        } else {
          console.log(
            "❌ [AutoOrgSelector] Invalid org cookie - user doesn't have access to:",
            existingOrgId
          );
        }
      }

      // Set to first active organization
      const firstOrg = activeMemberships[0];
      console.log(
        "✨ [AutoOrgSelector] Setting org cookie to:",
        firstOrg.orgId
      );

      setCurrentOrgIdCookie(firstOrg.orgId);
      setHasChecked(true);

      // Force a refresh to reload with the new org context
      console.log("🔄 [AutoOrgSelector] Refreshing page with org context...");
      router.refresh();
    };

    setupOrganization();
  }, [isLoaded, user, convexUser, userOrgs, memberships, hasChecked, router]);

  // Show loading state while setting up organization
  if (
    !hasChecked &&
    isLoaded &&
    user &&
    convexUser &&
    !getCurrentOrgIdFromCookie()
  ) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="mx-auto size-6 border-2 border-casuro-dark/20 border-t-casuro-dark rounded-full animate-spin" />
      </div>
    );
  }

  return <>{children}</>;
}
