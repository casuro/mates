"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage, SettingsSection } from "@/components/settings/kit";
import { TaskCards } from "./task-cards";
import { ModelRegistry } from "./model-registry";

// Settings > Models: which model each kind of work runs on, and which
// models the account allows at all. Mates make pictures with the picture
// models that are on there, one of which always is.
export default function ModelsSettingsPage() {
  const { accountId } = useAccount();
  return (
    <SettingsPage title="Models">
      <TaskCards organizationId={accountId} />
      <SettingsSection label="Allowed models">
        <ModelRegistry organizationId={accountId} />
      </SettingsSection>
    </SettingsPage>
  );
}
