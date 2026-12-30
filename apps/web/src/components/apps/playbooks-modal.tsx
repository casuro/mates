"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ArrowLeft, X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { AppCover } from "./app-cover";
import { OfficialMark, PlaybookCard, useStartPlaybook, type Playbook } from "./playbook-card";

// The library, as a window over the Apps pages: every playbook this
// account can start from (convex/microApps/playbooks.ts), as pictures.
// Picking one shows it on its own first; an app is made only by the button
// there, so nobody makes one by a stray click.

const NOT_ADMIN = "Only this workspace's admins can create apps. Ask an admin to create it, or to make you an admin.";

export function PlaybooksModal({
  open,
  onOpenChange,
  first,
  mateId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opened on one playbook, not on the whole library. */
  first?: Playbook | null;
  /** The mate that builds an app started here. */
  mateId?: string | null;
}) {
  const { accountId } = useAccount();
  const playbooks = useQuery(api.microApps.playbooks.list, open && accountId ? { organizationId: accountId } : "skip") as
    | Playbook[]
    | undefined;
  const canCreate = useQuery(api.core.auth.queries.isOrgAdmin, open && accountId ? { organizationId: accountId } : "skip");
  const { starting, begin } = useStartPlaybook(accountId, canCreate === false ? NOT_ADMIN : null);
  // undefined: whatever it was opened on; null: back at the library.
  const [picked, setPicked] = useState<Playbook | null | undefined>(undefined);
  const shown = picked === undefined ? (first ?? null) : picked;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setPicked(undefined);
        onOpenChange(next);
      }}
    >
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        className="flex h-[min(86svh,720px)] flex-col gap-0 overflow-hidden rounded-2xl border-casuro-dark/10 p-0 shadow-2xl outline-hidden sm:max-w-[920px] [&>button]:hidden"
      >
        <header className="flex h-12 shrink-0 items-center gap-1.5 pr-2.5 pl-3">
          {shown ? (
            <button
              type="button"
              onClick={() => setPicked(null)}
              aria-label="Back to all playbooks"
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-casuro-dark/60 outline-hidden transition-colors hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/25"
            >
              <ArrowLeft className="size-4" />
            </button>
          ) : null}
          <DialogTitle className="min-w-0 flex-1 truncate pl-2 text-[14px] font-medium text-casuro-dark">Playbooks</DialogTitle>
          <DialogDescription className="sr-only">Finished apps to start your own from.</DialogDescription>
          <DialogClose
            aria-label="Close"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-casuro-dark/60 transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
          >
            <X className="size-4" />
          </DialogClose>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-5">
          {shown ? (
            <div className="mx-auto flex h-full max-w-[640px] flex-col justify-center">
              <AppCover url={shown.coverUrl} name={shown.title} className="text-[28px]" />
              <div className="mt-4 flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <h3 className="flex items-center gap-1.5 text-[18px] leading-6 font-medium tracking-tight text-casuro-dark">
                    <span className="truncate">{shown.title}</span>
                    {shown.official ? <OfficialMark className="size-[18px]" /> : null}
                  </h3>
                  <p className="mt-0.5 truncate text-[13px] leading-5 text-casuro-dark/60">{shown.about}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void begin(shown, mateId)}
                  disabled={starting !== null}
                  className="inline-flex h-9 shrink-0 cursor-pointer items-center rounded-full bg-casuro-dark px-4 text-[13px] font-medium text-casuro-dark-foreground outline-hidden transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-casuro-dark/30 disabled:cursor-default disabled:opacity-60"
                >
                  {starting ? "Making your app…" : "Use this playbook"}
                </button>
              </div>
            </div>
          ) : playbooks === undefined ? (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="aspect-[1200/630] w-full rounded-xl" />
              ))}
            </div>
          ) : playbooks.length === 0 ? (
            <p className="flex h-full items-center justify-center text-[13px] text-casuro-dark/55">No playbooks yet.</p>
          ) : (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
              {playbooks.map((playbook) => (
                <PlaybookCard key={playbook._id} playbook={playbook} starting={false} disabled={false} onUse={() => setPicked(playbook)} />
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
