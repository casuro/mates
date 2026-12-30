"use client";

import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

export interface AccessControlState {
  isLoading: boolean;
  hasAccess: boolean | null;
  accessInfo: {
    reason:
      | "super_admin"
      | "active_user"
      | "not_active"
      | "not_authenticated"
      | "no_organization_membership";
    userType: "super_admin" | "regular_user";
    email?: string;
  } | null;
  error: string | null;
  // Helper functions for specific access scenarios
  isDeniedNoMembership: boolean;
  isDeniedNotAuthenticated: boolean;
}

export function useAccessControl(): AccessControlState {
  const accessData = useQuery(api.core.auth.index.getUserAccessStatus);

  // Handle loading state
  if (accessData === undefined) {
    return {
      isLoading: true,
      hasAccess: null,
      accessInfo: null,
      error: null,
      isDeniedNoMembership: false,
      isDeniedNotAuthenticated: false,
    };
  }

  // Handle query errors (like ConvexError from access control)
  if (accessData === null) {
    // This usually means there was an error in the query
    return {
      isLoading: false,
      hasAccess: false,
      accessInfo: null,
      error: "Unable to check access status",
      isDeniedNoMembership: false,
      isDeniedNotAuthenticated: true,
    };
  }

  const hasAccess = accessData.hasAccess;
  const reason = accessData.reason;

  return {
    isLoading: false,
    hasAccess,
    accessInfo: accessData,
    error: null,
    // Helper booleans for easy access denial checks
    isDeniedNoMembership:
      !hasAccess &&
      (reason === "no_organization_membership" || reason === "not_active"),
    isDeniedNotAuthenticated: !hasAccess && reason === "not_authenticated",
  };
}

// Helper hook for components that need to enforce access control
export function useRequireAccess(): {
  isLoading: boolean;
  accessGranted: boolean;
  accessDenialReason: "no_organization_membership" | "not_authenticated" | null;
  email?: string;
} {
  const {
    isLoading,
    hasAccess,
    accessInfo,
    isDeniedNoMembership,
    isDeniedNotAuthenticated,
  } = useAccessControl();

  if (isLoading) {
    return {
      isLoading: true,
      accessGranted: false,
      accessDenialReason: null,
    };
  }

  if (hasAccess) {
    return {
      isLoading: false,
      accessGranted: true,
      accessDenialReason: null,
      email: accessInfo?.email,
    };
  }

  // Determine the specific denial reason
  const accessDenialReason = isDeniedNoMembership
    ? "no_organization_membership"
    : "not_authenticated";

  return {
    isLoading: false,
    accessGranted: false,
    accessDenialReason,
    email: accessInfo?.email,
  };
}

// Hook to detect if we're in an access denied state (for layout purposes)
export function useAccessDeniedState(): boolean {
  const { hasAccess, isLoading } = useAccessControl();

  // If still loading, we don't know yet if access is denied
  if (isLoading) return false;

  // If hasAccess is false, we're in an access denied state
  return !hasAccess;
}
