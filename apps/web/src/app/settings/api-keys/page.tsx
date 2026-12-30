"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { APIKeyManagement } from "./api-key-management";

// Settings > API keys: the keys other systems use to call Casuro's API.
export default function APIKeysSettingsPage() {
  const { accountId } = useAccount();
  return (
    <SettingsPage title="API keys">
      <APIKeyManagement organizationId={accountId} />
    </SettingsPage>
  );
}
