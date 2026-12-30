"use client";

import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { OrgProfileCard } from "@/components/org/OrgProfileCard";
import { OrgActionsSection } from "@/components/org/OrgActionsSection";
import { OWN_SERVER } from "@/lib/edition-settings";

// Settings > Organization: what the organization is called and looks
// like, and deleting it. Everything else that used to sit
// on this page has a page of its own.
export default function OrganizationSettingsPage() {
  const { accountId } = useAccount();
  const org = useQuery(api.core.organizations.index.getOrganizationById, accountId ? { id: accountId } : "skip");

  return (
    <SettingsPage title={OWN_SERVER ? "Server" : "Organization"}>
      {/* Remounted once the organization loads: the fields start from it. */}
      <OrgProfileCard key={org?._id ?? "loading"} org={org} showActions />
      {!OWN_SERVER && <OrgActionsSection orgId={accountId} orgName={org?.name} />}
    </SettingsPage>
  );
}
