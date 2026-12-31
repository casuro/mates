"use client";

import { SettingsPage } from "@/components/settings/kit";
import { thisServer } from "@/components/team/addresses";
import { IphonePanel } from "@/components/team/iphone-app";

// Settings > iPhone app: for everybody on this server, each signs in on their own phone.
export default function IphoneSettingsPage() {
  return (
    <SettingsPage title="iPhone app">
      <IphonePanel address={thisServer()} />
    </SettingsPage>
  );
}
