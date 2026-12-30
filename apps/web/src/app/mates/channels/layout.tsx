"use client";

import { ProtectedPage } from "@/components/access-guard";

// /mates/channels: one channel open, the list of them being in the mates
// sidebar (SidebarChannels). Each page draws its own header, since the
// open channel's name and controls sit in it.

function ChannelsLayout({ children }: { children: React.ReactNode }) {
  return (
    // Dynamic viewport height, as a mate's page: the composer stays above a phone's address bar.
    <div className="flex h-[100dvh] min-w-0 flex-col">{children}</div>
  );
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedPage>
      <ChannelsLayout>{children}</ChannelsLayout>
    </ProtectedPage>
  );
}
