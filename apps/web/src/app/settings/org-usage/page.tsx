"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { OrgUsage } from "./org-usage";

// Settings > Org usage: what everyone spent, as figures and then by
// person and by mate. Its admins' page; a person's own spending is
// Settings > Usage.
export default function OrgUsageSettingsPage() {
  const { accountId } = useAccount();
  return <SettingsPage title="Org usage">{accountId && <OrgUsage organizationId={accountId} />}</SettingsPage>;
}
