"use client";

import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { usePathname, useRouter } from "next/navigation";
import { api } from "../../../convex/_generated/api";
import { AuthFrame, AuthLine, GO, QUIET, Refused } from "@/components/auth/auth-frame";
import { SignOutLink } from "@/components/auth/sign-out-link";
import { Button } from "@/components/ui/button";
import { classifyEmail } from "@/lib/email";
import { OWN_SERVER } from "@/lib/edition-settings";
import { onboardingAction } from "@/lib/account-onboarding";
import { accountOptionalPath } from "@/lib/account-selection";
import { setCurrentOrgIdCookie } from "@/lib/org-cookie";
import { useCurrentOrgId } from "@/hooks/useCurrentOrg";

export function AccountOnboarding({ children, userSynced }: {
  children: React.ReactNode;
  userSynced: boolean;
}) {
  const { user } = useUser();
  const pathname = usePathname() || "/";
  const router = useRouter();
  const selectedId = useCurrentOrgId();
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const userDoc = useQuery(api.core.users.main.getUser,
    userSynced && user ? { clerkId: user.id } : "skip");
  const seats = useQuery(api.core.users.memberships.listMembershipsForUser,
    userDoc?._id ? { userId: userDoc._id } : "skip");
  const invitations = useQuery(api.communication.emails.invites.mine, userDoc?._id ? {} : "skip");
  const [declined, setDeclined] = useState(false);
  const selected = useQuery(
    api.core.organizations.utils.getSelectedAccount,
    selectedId && userSynced ? { accountId: selectedId } : "skip",
  );
  const createOwn = useMutation(api.core.organizations.main.ensureOwnOrganization);

  // Seats they took. One kept for them is not theirs until they say yes.
  const taken = seats?.filter((seat) => seat.status !== "invited" && seat.status !== "external");
  const first = taken?.find((seat) => seat.status === "active")?.orgId;
  const action = !userSynced || !user || !taken || !invitations || accountOptionalPath(pathname) ||
    (selectedId && selected === undefined) ? null : onboardingAction({
      pathname,
      // An own server lets in whom its admin invited, whatever their address.
      emailReason: OWN_SERVER ? "ok" : classifyEmail(user.primaryEmailAddress?.emailAddress ?? "").reason,
      selectedAccountValid: Boolean(selected),
      hasAccount: Boolean(first),
      switchedOff: taken.length > 0 && !first,
      invited: invitations.length > 0 && !declined,
    });

  useEffect(() => {
    if (!action || action === "invited" || action === "off" || pending.current) return;
    if (action === "continue") {
      // Everyone lands on Mates, in the first organization they belong to.
      if (!selected && first) setCurrentOrgIdCookie(first);
      return;
    }
    if (action === "refuse") {
      router.replace("/auth/organization");
      return;
    }
    // Everybody starts with an organization: one of their own, made now.
    pending.current = true;
    void createOwn({}).then((accountId) => {
      setCurrentOrgIdCookie(accountId);
      router.replace("/");
    }).catch((cause: unknown) => {
      pending.current = false;
      setError(
        cause instanceof ConvexError && typeof cause.data === "string" ? cause.data
          : cause instanceof Error ? cause.message : "Could not create your organization",
      );
    });
  }, [action, createOwn, first, router, selected]);

  if (error) {
    return (
      <AuthFrame title="Something went wrong">
        <Refused>{error}</Refused>
      </AuthFrame>
    );
  }
  if (action === "invited" && invitations) return <Invited to={invitations} onDecline={() => setDeclined(true)} />;
  if (action === "off") {
    return (
      <AuthFrame title="Your access is switched off">
        <AuthLine>An admin of your organization can switch it on again.</AuthLine>
        <div className="mt-3 w-full">
          <SignOutLink />
        </div>
      </AuthFrame>
    );
  }
  return <>{children}</>;
}

type Invitation = FunctionReturnType<typeof api.communication.emails.invites.mine>[number];

/** Who signed in without opening their invitation takes it up here, or goes on without it. */
function Invited({ to, onDecline }: { to: Invitation[]; onDecline: () => void }) {
  const join = useMutation(api.communication.emails.invites.join);
  const [joining, setJoining] = useState(false);
  const [refused, setRefused] = useState("");
  const take = async (orgId: Invitation["orgId"]) => {
    setJoining(true);
    setRefused("");
    try {
      await join({ orgId });
      setCurrentOrgIdCookie(orgId);
    } catch (cause) {
      setRefused(cause instanceof ConvexError && typeof cause.data === "string" ? cause.data : "That did not work. Try again.");
      setJoining(false);
    }
  };
  return (
    <AuthFrame title={to.length === 1 ? `You are invited to ${to[0].organization}` : "You are invited"}>
      <div className="flex w-full flex-col gap-1.5">
        {to.map(({ orgId, organization }) => (
          <Button key={orgId} variant="casuroDark" className={GO} disabled={joining} onClick={() => void take(orgId)}>
            <span className="truncate">Join {organization}</span>
          </Button>
        ))}
        <Refused>{refused}</Refused>
        <button type="button" className={QUIET} disabled={joining} onClick={onDecline}>Not now</button>
      </div>
    </AuthFrame>
  );
}
