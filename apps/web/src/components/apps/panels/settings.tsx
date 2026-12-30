"use client";

import { appAddress, appsDomain } from "@/components/apps/logic";
import type { AppRecord } from "@/components/apps/types";
import { NameAndAddress } from "@/components/apps/back/settings/name-and-address";
import { WhoCanOpen } from "@/components/apps/back/settings/who-can-open";
import { Running } from "@/components/apps/back/settings/running";
import { DeleteApp } from "@/components/apps/back/settings/delete-app";

// An app's settings: its name, who
// can reach it, pausing it, and deleting it. The address is fixed at
// creation: renaming changes what people see, not where the app lives.
// One column the width of a form, read top to bottom from what the app is
// called to how it ends.

export function SettingsPanel({ app }: { app: AppRecord }) {
  const address = appAddress(app.slug, appsDomain());
  return (
    <div className="mx-auto w-full max-w-[640px] space-y-8">
      <NameAndAddress app={app} address={address} />
      <WhoCanOpen app={app} />
      <div className="space-y-2">
        <Running app={app} />
        <DeleteApp app={app} />
      </div>
    </div>
  );
}
