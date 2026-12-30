"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { MatesSection } from "@/components/org/MatesSection";

// Settings > Mates: what the organization lets its mates find and share,
// and the record of what they did in channels.
export default function MatesSettingsPage() {
  const { accountId } = useAccount();
  return (
    <SettingsPage title="Mates">
      <MatesSection organizationId={accountId} />
    </SettingsPage>
  );
}
