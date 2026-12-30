import { auth, clerkClient } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { fetchQuery } from "convex/nextjs";
import { api } from "../../../../../convex/_generated/api";
import {
  createOrganizationWithDetails,
  findConvexOrganizationByDomain,
  hasAnyConvexMembership,
} from "@/lib/org-routing";
import { mayMakeOrganization, organizationExtras } from "@/lib/edition-organization";
import { AuthFrame, AuthLine } from "@/components/auth/auth-frame";
import { SignOutLink } from "@/components/auth/sign-out-link";
import { OnboardingWizard } from "@/components/auth/OnboardingWizard";
import { AccessDenied } from "@/components/access-denied";
import { SITE_NAME } from "@/lib/site";

function getBaseAppUrl(): string {
  return process.env.NEXT_PUBLIC_BASE_APP_URL || "/";
}

export default async function OrganizationGate({
  searchParams,
}: {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  const email = user.primaryEmailAddress?.emailAddress?.toLowerCase();

  // Derive domain strictly from email, not from URL
  const domain = email && email.includes("@") ? email.split("@")[1] : "";

  if (!domain) {
    return (
      <AuthFrame title="Ask to be invited">
        <AuthLine>An admin can invite you with your work email.</AuthLine>
        <div className="mt-3 w-full">
          <SignOutLink redirectUrl={getBaseAppUrl()} />
        </div>
      </AuthFrame>
    );
  }

  // Invitation tokens are now handled exclusively via /auth/invitation/[token]

  // Check for organization in both Clerk and Convex FIRST
  // Use only Convex organization for modern organization management
  const org = await findConvexOrganizationByDomain(domain);

  // Somebody who may not make an organization, and has none to join, is
  // told so by the AccessDenied screen, which has the sign-out control.
  if (!org) {
    // getUser answers only for the signed-in person, so the call carries
    // their session.
    const caller = async () => {
      const token = (await (await auth()).getToken({ template: "convex" })) ?? undefined;
      return await fetchQuery(api.core.users.main.getUser, { clerkId: userId }, { token }).catch(() => null);
    };
    if (!(await mayMakeOrganization(email ?? "", caller))) {
      return <AccessDenied reason="no_organization_membership" email={email} />;
    }
  }

  // Check if user has any Convex memberships before showing create form
  const hasConvexMembership = await hasAnyConvexMembership(userId);

  // If user has Convex memberships but no domain org, redirect to home
  if (hasConvexMembership) {
    redirect("/");
  }

  // No org found in either system and no Convex memberships → present create form (branded)
  if (!org) {
    const extras = organizationExtras(await searchParams);

    async function create(formData: FormData) {
      "use server";
      const name = String(formData.get("name") || "").trim();
      const imageUrl = String(formData.get("imageUrl") || "");
      const website = String(formData.get("website") || "");

      // Double check to avoid duplicate. This should never happen but just in case.
      const existing = await findConvexOrganizationByDomain(domain);
      if (existing) {
        throw new Error("Organization already exists");
      }

      const result = await createOrganizationWithDetails(
        {
          name,
          domain,
          imageUrl: imageUrl || undefined,
          website: website || undefined,
          extras,
        },
        userId as string
      );

      // Return success and org ID so client can set cookie and reload
      // We don't use redirect() here because it doesn't clear Convex query cache
      return { success: true, orgId: result.id };
    }

    return (
      <OnboardingWizard
        domain={domain}
        onSubmit={create}
      />
    );
  }

  // Organization exists in Convex - show "ask admin to invite" message
  return (
    <AuthFrame title={`${org.name} is already on ${SITE_NAME}`}>
      <AuthLine>Ask an admin to invite you.</AuthLine>
      <div className="mt-3 w-full">
        <SignOutLink />
      </div>
    </AuthFrame>
  );
}
