"use client";

import { AuthFrame, AuthLine, GO, QUIET } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";
import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { setCurrentOrgIdCookie } from "@/lib/org-cookie";
import { classifyEmail } from "@/lib/email";
import { SITE_NAME } from "@/lib/site";

interface AccessDeniedProps {
  reason:
    | "no_organization_membership"
    | "not_authenticated";
  email?: string;
}

export function AccessDenied({ reason, email }: AccessDeniedProps) {
  const { signOut } = useAuth();
  const router = useRouter();
  const emailReason = classifyEmail(email ?? "").reason;
  const isBusinessEmail = emailReason === "ok";

  useEffect(() => {
    if (reason === "no_organization_membership") {
      if (isBusinessEmail) router.replace("/auth/organization");
      else if (emailReason === "free") router.replace("/");
    }
  }, [emailReason, isBusinessEmail, reason, router]);

  const handleSignOut = async () => {
    setCurrentOrgIdCookie(null);
    await signOut();
    router.push("/");
  };

  // Account onboarding resolves the destination for either email type.
  if (reason === "no_organization_membership" && (isBusinessEmail || emailReason === "free")) {
    return (
      <main role="status" aria-label="One moment" className="min-h-[100dvh] w-full bg-casuro-muted" />
    );
  }

  // No organization, and an address that may not make one
  if (reason === "no_organization_membership") {
    return (
      <AuthFrame title="Ask to be invited">
        <AuthLine>A colleague can invite you to their organization.</AuthLine>
        {email && <p className="mt-3 max-w-full truncate text-[13px] text-casuro-dark/60">{email}</p>}
        <button type="button" onClick={handleSignOut} className={`${QUIET} mt-3`}>
          Sign out
        </button>
      </AuthFrame>
    );
  }

  // Not authenticated fallback
  return (
    <AuthFrame title={SITE_NAME}>
      <Button variant="casuroDark" onClick={() => router.push("/sign-in")} className={GO}>
        Sign in
      </Button>
    </AuthFrame>
  );
}
