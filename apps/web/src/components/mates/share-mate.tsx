"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { ArrowCounterClockwise, Check, Link as LinkIcon, ShareNetwork } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { errorMessage } from "@/components/apps/logic";
import { copyComing } from "@/components/lessons/writing";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { lookOf } from "@/lib/mate-file";
import type { OwnAvatar } from "@/lib/own-avatar";
import { FADE, useGoesOn } from "./goes-on";
import { MateAvatar } from "./mate-avatar";

// Sharing a mate by link (convex/mates/links.ts): its owner sees the whole
// file, may change it, and that text is what goes out.

// The sizes of the lesson editor's bar; taller to the finger on a phone.
const BUTTON = "h-9 gap-1.5 rounded-full px-3 text-[13px] has-[>svg]:px-3 md:h-7 md:px-2.5 md:text-[12px] md:has-[>svg]:px-2.5";

export interface MateDraft {
  /** The copy the mate prepared, or the file as the mate is now. */
  text: string;
  prepared: boolean;
  /** The file as the mate is now. */
  now: string;
  /** Its own picture, which goes along while the text says so. */
  avatar: OwnAvatar | null;
  /** What is out, when anything is. */
  shared: { token: string; text: string } | null;
}

/** What the dialog opens with. A prepared copy waits there for Copy link; until then the link says what it said. */
export const startOf = (draft: MateDraft): string => (draft.prepared ? draft.text : (draft.shared?.text ?? draft.text));

export function ShareMate({ mateId, name }: { mateId: Id<"mates">; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} className={`${BUTTON} text-casuro-dark`}>
        <ShareNetwork className="size-3.5" />
        Share
      </Button>
      <ShareMateLive mateId={mateId} name={name} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The dialog with the mate's own file in it. */
export function ShareMateLive({ mateId, name, open, onOpenChange }: { mateId: Id<"mates">; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const draft = useQuery(api.mates.links.draft, open ? { mateId } : "skip");
  const publish = useAction(api.mates.links.publish);
  const stop = useMutation(api.mates.links.stop);
  return (
    <ShareMateDialog
      open={open}
      onOpenChange={onOpenChange}
      name={name}
      draft={draft ?? null}
      onPublish={async (text) => `${window.location.origin}/mate/${(await publish({ mateId, text })).token}`}
      onStop={async () => void (await stop({ mateId }))}
    />
  );
}

type Sharing = { name: string; draft: MateDraft | null; onPublish: (text: string) => Promise<string>; onStop: () => Promise<void> };

export function ShareMateDialog({ open, onOpenChange, ...sharing }: Sharing & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="grid-cols-[minmax(0,1fr)] gap-3 p-4 sm:max-w-2xl">
        {sharing.draft ? (
          <File {...sharing} draft={sharing.draft} />
        ) : (
          <>
            <Title name={sharing.name} face={<Skeleton className="size-7 shrink-0 rounded-full" />} />
            <Skeleton className="h-[min(60dvh,30rem)] w-full rounded-lg" />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** With the face that goes out. */
const Title = ({ name, face }: { name: string; face: ReactNode }) => (
  <DialogTitle className="flex h-7 items-center gap-2 pr-8 text-[14px] leading-5 font-medium">
    {face}
    <span className="min-w-0 truncate">Share {name}</span>
  </DialogTitle>
);

function File({ name, draft, onPublish, onStop }: Sharing & { draft: MateDraft }) {
  // Null until something is written: what the mate prepared, what is out, or the mate as it is now.
  const [written, setWritten] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState("");
  const text = written ?? startOf(draft);
  const { ref, goesOn } = useGoesOn<HTMLTextAreaElement>(text);
  const look = lookOf(text);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const write = (next: string) => {
    setError("");
    setWritten(next);
  };
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e, "That did not work. Try again."));
    }
    setBusy(false);
  };
  const copy = () =>
    run(async () => {
      await copyComing(onPublish(text));
      setCopied(true);
    });
  const stop = () =>
    run(async () => {
      setWritten(text);
      await onStop();
    });

  return (
    <>
      <Title name={name} face={<MateAvatar name={name} label="" shape={look.face} avatar={look.picture ? draft.avatar : null} size={28} />} />
      <div className="relative">
        <Textarea
          ref={ref}
          aria-label="The file that is shared"
          value={text}
          onChange={(e) => write(e.target.value)}
          spellCheck={false}
          className="field-sizing-fixed h-[min(60dvh,30rem)] resize-none rounded-lg border-0 bg-casuro-muted p-3 font-mono text-[16px] leading-6 break-words shadow-none md:text-[13px] md:leading-5"
        />
        {goesOn && <div aria-hidden className={`${FADE} rounded-b-lg from-casuro-muted`} />}
      </div>
      {error && <p role="alert" className="text-[13px] leading-5 break-words text-destructive">{error}</p>}
      <div className="flex items-center">
        {draft.shared && (
          <Button variant="ghost" disabled={busy} onClick={() => setAsked(true)} className={`${BUTTON} -ml-3 text-casuro-dark/60 md:-ml-2.5 hover:text-casuro-dark`}>
            Stop sharing
          </Button>
        )}
        <div className="ml-auto flex items-center md:gap-1.5">
          {text !== draft.now && (
            <Button variant="ghost" disabled={busy} onClick={() => write(draft.now)} className={`${BUTTON} text-casuro-dark/60 hover:text-casuro-dark`}>
              <ArrowCounterClockwise className="size-3.5 max-sm:hidden" />
              Start over
            </Button>
          )}
          <Button variant="casuroDark" disabled={busy || !text.trim()} onClick={() => void copy()} className={BUTTON}>
            {copied ? <Check className="size-3.5" /> : <LinkIcon className="size-3.5" />}
            <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
          </Button>
        </div>
      </div>
      <AlertDialog open={asked} onOpenChange={setAsked}>
        <AlertDialogContent aria-describedby={undefined} className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Stop sharing {name}?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void stop()}>Stop sharing</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
