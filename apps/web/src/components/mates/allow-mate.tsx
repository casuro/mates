"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { errorMessage } from "@/components/apps/logic";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { partsOfJob } from "@/lib/mate-file";
import type { OwnAvatar } from "@/lib/own-avatar";
import { FADE, useGoesOn } from "./goes-on";
import { MateAvatar } from "./mate-avatar";
import { MateParts } from "./mate-parts";

const BUTTON = "h-9 shrink-0 rounded-full px-3 text-[13px] md:h-7 md:px-2.5 md:text-[12px]";
type Given = NonNullable<FunctionReturnType<typeof api.mates.links.toAllow>>;

type Look = { shape: string; avatar: OwnAvatar | null };

/** Above the chat of a mate added from a link, until its owner lets it do more than talk (convex/mates/locked.ts). */
export function AllowMate({ mateId, name, shape, avatar }: Look & { mateId: Id<"mates">; name: string }) {
  const [open, setOpen] = useState(false);
  const given = useQuery(api.mates.links.toAllow, open ? { mateId } : "skip");
  const allow = useMutation(api.mates.links.allow);
  return (
    <AllowMateBar
      name={name}
      shape={shape}
      avatar={avatar}
      open={open}
      onOpenChange={setOpen}
      given={given ?? null}
      onAllow={async () => {
        const { lessonsLeftOut: n } = await allow({ mateId });
        if (n) toast(`Your Library is full. ${n === 1 ? "One lesson was" : `${n} lessons were`} not added.`);
      }}
    />
  );
}

type Allowing = Look & { name: string; given: Given | null; onAllow: () => Promise<void> };

export function AllowMateBar({ open, onOpenChange, ...allowing }: Allowing & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const ask = `Let ${allowing.name} use your computer, plugins and accounts?`;
  return (
    <div className="px-3 sm:px-6">
      <div className="mx-auto flex w-full max-w-3xl items-center gap-3 rounded-xl bg-casuro-muted py-1.5 pr-1.5 pl-3.5 text-[13px] leading-5 text-casuro-dark">
        <p className="min-w-0 flex-1 break-words">{ask}</p>
        <Button variant="casuroDark" onClick={() => onOpenChange(true)} className={BUTTON}>
          Allow
        </Button>
      </div>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined} className="grid-cols-[minmax(0,1fr)] gap-3 p-4">
          <DialogTitle className="flex items-center gap-2.5 pr-8 text-[14px] leading-5 font-medium">
            <MateAvatar name={allowing.name} label="" shape={allowing.shape} avatar={allowing.avatar} size={32} />
            <span className="min-w-0 break-words">{ask}</span>
          </DialogTitle>
          {allowing.given ? <Everything {...allowing} given={allowing.given} /> : <Skeleton className="h-60 w-full rounded-xl" />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** What it will do from then on, and the Allow that counts. */
function Everything({ given, onAllow }: Allowing & { given: Given }) {
  const { ref, goesOn } = useGoesOn<HTMLDivElement>(given);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const press = async () => {
    setBusy(true);
    setError("");
    try {
      await onAllow();
    } catch (e) {
      setError(errorMessage(e, "That did not work. Try again."));
    }
    setBusy(false);
  };
  return (
    <>
      <div className="relative min-h-0">
        <div ref={ref} tabIndex={0} className="max-h-[min(60dvh,30rem)] overflow-y-auto overscroll-contain rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          <MateParts {...partsOfJob(given.job)} routines={given.routines} lessons={given.lessons} fill="bg-casuro-muted" open />
        </div>
        {goesOn && <div aria-hidden className={`${FADE} from-background`} />}
      </div>
      {error && <p role="alert" className="text-[13px] leading-5 break-words text-destructive">{error}</p>}
      <Button variant="casuroDark" disabled={busy} onClick={() => void press()} className={`${BUTTON} ml-auto`}>
        Allow
      </Button>
    </>
  );
}
