"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { MyUsage } from "./my-usage";

// Settings > Usage: what the person looking spent (my-usage.tsx).
export default function UsageSettingsPage() {
  const { accountId, accountKind } = useAccount();
  return (
    <SettingsPage title="Usage">
      {accountId && accountKind !== "unknown" && <MyUsage organizationId={accountId} />}
    </SettingsPage>
  );
}
