"use client";

import { useState } from "react";
import { makeAssistantDataUI, type ThreadMessageLike } from "@assistant-ui/react";
import { ShareNetwork } from "@phosphor-icons/react/ssr";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { preparedCopyAt } from "@/lib/mate-chat/app-cards";
import { ShareMateLive } from "./share-mate";

// The copy a mate prepared to be shared, in its chat: the way to the Share
// dialog, where its owner reads it and shares it. Drawn whether or not the
// mate's working is shown: it is for the owner.

interface ShareCardData {
  mateId: Id<"mates">;
  name: string;
}

export function ShareCardFace({ onShare }: { onShare: () => void }) {
  return (
    <div className="mt-3 mb-2 flex w-fit max-w-full items-center gap-2 rounded-xl bg-casuro-muted py-1.5 pr-1.5 pl-3">
      <ShareNetwork className="size-4 shrink-0 text-casuro-dark/60" />
      <span className="min-w-0 truncate text-[13px] leading-5 text-casuro-dark">Prepared a copy to share</span>
      <Button size="sm" variant="casuroDark" onClick={onShare} className="ml-2 h-7 rounded-full px-3 text-[12px]">
        Share
      </Button>
    </div>
  );
}

export const ShareChatCard = makeAssistantDataUI<ShareCardData>({
  name: "share-copy",
  render: function ShareCardPart({ data }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <ShareCardFace onShare={() => setOpen(true)} />
        <ShareMateLive mateId={data.mateId} name={data.name} open={open} onOpenChange={setOpen} />
      </>
    );
  },
});

/** The mate's thread with the way to the prepared copy under the last reply that prepared one. */
export function withShareCard(list: ThreadMessageLike[], data: ShareCardData): ThreadMessageLike[] {
  const at = preparedCopyAt(list as Parameters<typeof preparedCopyAt>[0]);
  return list.map((message, i) =>
    i === at && typeof message.content !== "string" ? { ...message, content: [...message.content, { type: "data-share-copy" as const, data }] } : message,
  );
}
