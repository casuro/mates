"use client";

import { ChatsCircle } from "@phosphor-icons/react/ssr";
import { MatesSectionHeader } from "@/components/mates/mates-section-header";

// No channel open: the channels are in the mates sidebar, so the page says
// where to find one.

export default function Page() {
  return (
    <>
      <MatesSectionHeader page="Channels" />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-casuro-muted text-casuro-dark">
        <ChatsCircle className="size-5" />
      </span>
      <p className="mt-3 text-sm font-medium text-casuro-dark">No channel open</p>
      <p className="mt-1 max-w-xs text-xs leading-relaxed text-muted-foreground">
        Pick one under Channels in the sidebar, or open one with the + beside it.
      </p>
      </div>
    </>
  );
}
