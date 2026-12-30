"use client";

import { useParams } from "next/navigation";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { useAccount } from "@/components/account-provider";
import { ChannelView } from "@/components/mates/mate-channels";

// One channel, open (the mates sidebar lists them).

export default function Page() {
  const { accountId } = useAccount();
  const { channelId } = useParams<{ channelId: string }>();
  if (!accountId) return null;
  return <ChannelView organizationId={accountId as Id<"organizations">} channelId={channelId as Id<"mateChannels">} />;
}
