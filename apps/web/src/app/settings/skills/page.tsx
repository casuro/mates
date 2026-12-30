"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { SkillsLibrary } from "@/components/skills/skills-library";

// Settings > Skills: the organization's library. Anyone
// in it can read a skill; its admins write them.
export default function SkillsSettingsPage() {
  const { accountId } = useAccount();
  return (
    <SettingsPage title="Skills">
      <SkillsLibrary organizationId={accountId} />
    </SettingsPage>
  );
}
