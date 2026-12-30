"use client";

import { useAccount } from "@/components/account-provider";
import { SettingsPage } from "@/components/settings/kit";
import { OutsideAgents } from "./outside-agents";

// Settings > Agents: the bots outside Casuro this person's mates
// may hand work to. Each person sees only their own.
export default function OutsideAgentsSettingsPage() {
  const { accountId } = useAccount();
  return (
    <SettingsPage title="Agents">
      <OutsideAgents organizationId={accountId} />
    </SettingsPage>
  );
}
