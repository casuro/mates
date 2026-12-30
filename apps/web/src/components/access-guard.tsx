"use client";

import { ReactNode, Component, ErrorInfo } from "react";
import { useRequireAccess } from "@/hooks/use-access-control";
import { AccessDenied } from "./access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { ConvexError } from "convex/values";
import { AutoOrgSelector } from "./auth/AutoOrgSelector";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

// Error boundary to catch access denied errors from server-side queries
interface AccessErrorBoundaryState {
  hasError: boolean;
  accessDenialReason: "no_organization_membership" | "not_authenticated" | null;
  userEmail?: string;
}

class AccessErrorBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  AccessErrorBoundaryState
> {
  constructor(props: { children: ReactNode; fallback?: ReactNode }) {
    super(props);
    this.state = { hasError: false, accessDenialReason: null };
  }

  static getDerivedStateFromError(error: any): AccessErrorBoundaryState {
    console.log("🔍 [AccessErrorBoundary] Checking error:", error);
    console.log("🔍 [AccessErrorBoundary] Error type:", error?.constructor?.name);
    console.log("🔍 [AccessErrorBoundary] Error message:", error?.message);
    console.log("🔍 [AccessErrorBoundary] Error data:", error?.data);

    // Check if this is an AccessDeniedError with structured data
    if (error instanceof ConvexError && error.data?.isAccessDenied) {
      console.log("✅ [AccessErrorBoundary] Matched: AccessDeniedError with structured data");
      return {
        hasError: true,
        accessDenialReason: error.data.reason,
        userEmail: error.data.email,
      };
    }

    // Check if this is a ConvexError with access control related message
    if (error instanceof ConvexError) {
      const message = error.message || "";
      console.log("🔍 [AccessErrorBoundary] ConvexError detected, message:", message);

      // Check for access denied errors
      if (
        message.includes("Access denied") ||
        message.includes("Not authorized") ||
        message.includes("Unauthorized") ||
        message.includes("no_organization_membership")
      ) {
        console.log("✅ [AccessErrorBoundary] Matched: Generic access denied");
        // Try to determine the specific reason from error data
        const errorData = error.data;

        if (errorData?.reason) {
          return {
            hasError: true,
            accessDenialReason: errorData.reason,
            userEmail: errorData.email,
          };
        }

        // Try to parse reason from message
        if (
          message.includes("no_organization_membership") ||
          message.includes("not_active")
        ) {
          return {
            hasError: true,
            accessDenialReason: "no_organization_membership",
          };
        }

        // Default to not_authenticated for generic unauthorized errors
        return {
          hasError: true,
          accessDenialReason: "not_authenticated",
        };
      }
    }

    // Check for other common access denied patterns (non-ConvexError)
    if (
      error?.message?.includes("Unauthorized") ||
      error?.message?.includes("Not authorized")
    ) {
      console.log("✅ [AccessErrorBoundary] Matched: Non-Convex unauthorized error");
      return {
        hasError: true,
        accessDenialReason: "not_authenticated",
      };
    }

    console.log("❌ [AccessErrorBoundary] No match - letting error propagate");
    return { hasError: false, accessDenialReason: null };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Access Error Boundary caught an error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError && this.state.accessDenialReason) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <AccessDenied
          reason={this.state.accessDenialReason}
          email={this.state.userEmail}
        />
      );
    }

    return this.props.children;
  }
}

interface AccessGuardProps {
  children: ReactNode;
  loadingComponent?: ReactNode;
  fallback?: ReactNode;
}

export function AccessGuard({
  children,
  loadingComponent,
  fallback,
}: AccessGuardProps) {
  const { isLoading, accessGranted, accessDenialReason, email } =
    useRequireAccess();

  // Show loading state while checking access
  if (isLoading) {
    return (
      loadingComponent || (
        <div className="min-h-screen flex items-center justify-center">
          <div className="space-y-4 w-full max-w-md px-4">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        </div>
      )
    );
  }

  // If access denied, show AccessDenied component (or fallback if provided)
  if (!accessGranted && accessDenialReason) {
    if (fallback) {
      return <>{fallback}</>;
    }

    return <AccessDenied reason={accessDenialReason} email={email} />;
  }

  // Wrap children in error boundary to catch runtime access errors
  // Also wrap with AutoOrgSelector to automatically set org cookie if needed
  return (
    <AccessErrorBoundary fallback={fallback}>
      <AutoOrgSelector>{children}</AutoOrgSelector>
    </AccessErrorBoundary>
  );
}

// Comprehensive wrapper for protected pages that handles both client and server-side access control
export function WithAccessControl({
  children,
  loadingComponent,
  fallback,
}: {
  children: ReactNode;
  loadingComponent?: ReactNode;
  fallback?: ReactNode;
}) {
  return (
    <AccessErrorBoundary fallback={fallback}>
      <AccessGuard loadingComponent={loadingComponent} fallback={fallback}>
        {children}
      </AccessGuard>
    </AccessErrorBoundary>
  );
}

// Simple wrapper for basic page protection
export function ProtectedPage({
  children,
  loadingComponent,
}: {
  children: ReactNode;
  loadingComponent?: ReactNode;
}) {
  return (
    <WithAccessControl loadingComponent={loadingComponent}>
      {children}
    </WithAccessControl>
  );
}
