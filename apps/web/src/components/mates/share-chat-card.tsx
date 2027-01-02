"use client";

import { useMemo, useState } from "react";
import { makeAssistantDataUI, type ThreadMessageLike } from "@assistant-ui/react";
import { toast } from "sonner";
import type { Id } from "../../../convex/_generated/dataModel";
import { errorMessage } from "@/components/apps/logic";
import { copyComing } from "@/components/lessons/writing";
import { Button } from "@/components/ui/button";
import { preparedCopyAt } from "@/lib/mate-chat/app-cards";
import { draftOf } from "@/lib/mate-draft";
import { BUTTON, CopyWords, QUIET, ShareFace, ShareMateLive, startOf, useCopied, useSharing, type MateDraft } from "./share-mate";

// The copy a mate prepared to be shared, in its chat: a card with its
// link, and the way to the Share dialog. Drawn whether or not the
// mate's working is shown: it is for the owner.

interface ShareCardData {
  mateId: Id<"mates">;
  name: string;
}

export function ShareCardFace({ draft: given, onCopy, onShare }: { draft: MateDraft; onCopy: (text: string) => Promise<string>; onShare: () => void }) {
  const text = startOf(given);
  const draft = useMemo(() => draftOf(text), [text]);
  const [busy, setBusy] = useState(false);
  const [copied, tell] = useCopied();
  const copy = async () => {
    setBusy(true);
    try {
      await copyComing(onCopy(text));
      tell();
    } catch (error) {
      toast.error(errorMessage(error, "That did not work. Try again."));
    }
    setBusy(false);
  };
  return (
    <div className="mt-3 mb-2 w-full max-w-[340px] rounded-[20px] bg-casuro-muted p-3.5 text-casuro-dark">
      <div className="flex items-center gap-3">
        <ShareFace draft={draft} avatar={given.avatar} size={68} className="bg-background" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] leading-5 font-medium">{draft.name}</p>
          <p className="mt-px line-clamp-2 text-[13px] leading-[18px] break-words text-casuro-dark/60">{draft.description || draft.job}</p>
        </div>
      </div>
      <div className="mt-3.5 flex gap-2">
        <Button variant="casuroDark" disabled={busy} onClick={() => void copy()} className={BUTTON}>
          <CopyWords copied={copied} />
        </Button>
        <Button onClick={onShare} className={`${BUTTON} ${QUIET}`}>View details</Button>
      </div>
    </div>
  );
}

export const ShareChatCard = makeAssistantDataUI<ShareCardData>({
  name: "share-copy",
  render: function ShareCardPart({ data }) {
    const [open, setOpen] = useState(false);
    const { draft, publish } = useSharing(data.mateId, true);
    return (
      <>
        {draft && <ShareCardFace draft={draft} onCopy={publish} onShare={() => setOpen(true)} />}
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
