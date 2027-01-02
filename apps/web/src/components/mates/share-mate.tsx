"use client";

import { useEffect, useId, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { CaretLeft, CaretRight, Check, DotsThree, Link as LinkIcon, Plus, ShareNetwork, X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { errorMessage } from "@/components/apps/logic";
import { copyComing } from "@/components/lessons/writing";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { fillBox } from "@/lib/mate-chat/fill";
import { ABOUT, ASK, draftOf, emptyEntry, finished, finishedOrNull, PART, PARTS, summaryOf, switched, withEntries, type Draft, type Field, type Part } from "@/lib/mate-draft";
import type { OwnAvatar } from "@/lib/own-avatar";
import { cn } from "@/lib/utils";
import { MateAvatar } from "./mate-avatar";

// Sharing a mate by link (convex/mates/links.ts): its owner sees it as a
// card, and on a page for each part of it reads, changes, adds and takes out
// (lib/mate-draft.ts). The file that makes is what goes out.

export const BUTTON = "h-9 gap-1.5 rounded-full px-3.5 text-[13px] has-[>svg]:px-3.5 md:h-8 md:px-3 md:has-[>svg]:px-3";
export const QUIET = "bg-casuro-dark/[0.06] text-casuro-dark shadow-none hover:bg-casuro-dark/10";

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
      <Button variant="ghost" onClick={() => setOpen(true)} className="h-9 gap-1.5 rounded-full px-3 text-[13px] text-casuro-dark has-[>svg]:px-3 md:h-7 md:px-2.5 md:text-[12px] md:has-[>svg]:px-2.5">
        <ShareNetwork className="size-3.5" />
        Share
      </Button>
      <ShareMateLive mateId={mateId} name={name} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** What the server has of it, and what can be done with it. */
export function useSharing(mateId: Id<"mates">, on: boolean) {
  const draft = useQuery(api.mates.links.draft, on ? { mateId } : "skip");
  const publish = useAction(api.mates.links.publish);
  return { draft: draft ?? null, publish: async (text: string) => `${window.location.origin}/mate/${(await publish({ mateId, text })).token}` };
}

/** The dialog with the mate's own file in it. */
export function ShareMateLive({ mateId, name, open, onOpenChange }: { mateId: Id<"mates">; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { draft, publish } = useSharing(mateId, open);
  const stop = useMutation(api.mates.links.stop);
  const prepare = useMutation(api.mates.links.prepare);
  return (
    <ShareMateDialog
      open={open}
      onOpenChange={onOpenChange}
      name={name}
      draft={draft}
      onPublish={publish}
      onPrepare={async (text) => void (await prepare({ mateId, text }))}
      onStop={async () => void (await stop({ mateId }))}
      onAsk={() => fillBox(mateId, ASK)}
    />
  );
}

interface Sharing {
  name: string;
  draft: MateDraft | null;
  onPublish: (text: string) => Promise<string>;
  /** Keeps the text as the copy to share. */
  onPrepare: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
  /** The mate is to change it: its message box is next. */
  onAsk: () => void;
}

export function ShareMateDialog({ open, onOpenChange, ...sharing }: Sharing & { open: boolean; onOpenChange: (open: boolean) => void }) {
  // Set where the copy is, as closing has to keep what was changed in it.
  const [leave, setLeave] = useState<{ now: () => void } | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => (next || !leave ? onOpenChange(next) : leave.now())}>
      <DialogContent
        aria-describedby={undefined}
        // Itself, not its first button, which is Close.
        tabIndex={-1}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        className="grid-cols-[minmax(0,1fr)] gap-0 p-4 outline-none sm:max-w-[440px]"
      >
        <DialogTitle className="sr-only">Share {sharing.name}</DialogTitle>
        {sharing.draft ? (
          <Copy {...sharing} draft={sharing.draft} onLeave={setLeave} onClose={() => onOpenChange(false)} />
        ) : (
          <div className="flex flex-col items-center pt-3">
            <Skeleton className="size-[104px] rounded-[28%]" />
            <Skeleton className="mt-6 h-[300px] w-full rounded-2xl" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The picture that goes along: the mate's own only while the copy says so. */
export function ShareFace({ draft, avatar, size, className }: { draft: Draft; avatar: OwnAvatar | null; size: number; className?: string }) {
  return (
    <span className={cn("block shrink-0 overflow-hidden rounded-[28%]", className)} style={{ width: size, height: size }}>
      <MateAvatar name={draft.name} label="" shape={draft.look.face} avatar={draft.look.picture ? avatar : null} size={size} className="block" />
    </span>
  );
}

/** "Link copied", for a moment. */
export function useCopied() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, () => setCopied(true)] as const;
}

export const CopyWords = ({ copied }: { copied: boolean }) => (
  <>
    {copied ? <Check className="size-3.5" /> : <LinkIcon className="size-3.5" />}
    <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
  </>
);

function Copy({ name, draft: given, onPublish, onPrepare, onStop, onAsk, onLeave, onClose }: Sharing & { draft: MateDraft; onLeave: (leave: { now: () => void } | null) => void; onClose: () => void }) {
  // As it was when this opened; what the server hears from here changes nothing in it.
  const [draft, setDraft] = useState(() => draftOf(startOf(given), given.now));
  // The text as it is kept: what was changed after it is kept too, when this closes.
  const [kept, setKept] = useState(() => finishedOrNull(draft));
  const [page, setPage] = useState<Part | "about" | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, tell] = useCopied();
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    onLeave({
      now: () => {
        const text = finishedOrNull(draft);
        if (text && text !== kept) void onPrepare(text).catch(() => {});
        onClose();
      },
    });
    return () => onLeave(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest is made anew on every render, and only what is written matters
  }, [draft, kept]);

  const change = (next: Draft) => {
    setError("");
    setDraft(next);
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
      const text = finished(draft);
      await copyComing(onPublish(text));
      setKept(text);
      tell();
    });
  const ask = () =>
    run(async () => {
      // The mate goes on from what was changed here.
      const text = finished(draft);
      if (text !== kept) await onPrepare(text);
      onClose();
      onAsk();
    });
  const fresh = draftOf(given.now);
  const changed = finishedOrNull(draft) !== finishedOrNull(fresh);

  return (
    <>
      {page ? (
        <Page key={page} page={page} draft={draft} onChange={change} onBack={() => setPage(null)} />
      ) : (
        <div className="-mx-4 max-h-[70dvh] overflow-y-auto px-4 pt-3">
          <div className="flex flex-col items-center text-center">
            <ShareFace draft={draft} avatar={given.avatar} size={104} className="bg-casuro-muted" />
            <p className="mt-2.5 max-w-full font-[family-name:var(--font-schibsted)] text-[24px] leading-7 font-medium tracking-[-0.02em] break-words text-balance">{draft.name || "No name"}</p>
            {draft.description && <p className="mt-1 line-clamp-3 max-w-[340px] text-[14px] leading-5 break-words text-pretty text-casuro-dark/60">{draft.description}</p>}
          </div>
          <ul className="mt-4 divide-y divide-casuro-dark/[0.06] overflow-hidden rounded-2xl bg-casuro-muted">
            <Row title="Job" line={draft.job || "None"} onOpen={() => setPage("about")} />
            {PARTS.map((part) => (
              <Row key={part} title={PART[part].title} line={summaryOf(draft, part)} onOpen={() => setPage(part)} />
            ))}
          </ul>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] leading-5 break-words text-destructive">{error}</p>}
      {!page && (
        <div className="mt-4 flex items-center gap-1.5">
          <Button disabled={busy} onClick={() => void ask()} className={cn(BUTTON, QUIET, "min-w-0 shrink")}>
            <span className="truncate">Ask {name} to change it</span>
          </Button>
          <div className="ml-auto flex items-center gap-1.5">
            {(changed || given.shared) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="More" disabled={busy} className="size-9 rounded-full text-casuro-dark/60 hover:text-casuro-dark md:size-8">
                    <DotsThree weight="bold" className="size-5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {changed && <DropdownMenuItem onClick={() => change(fresh)}>Start over</DropdownMenuItem>}
                  {given.shared && <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setAsked(true)}>Stop sharing</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button variant="casuroDark" disabled={busy} onClick={() => void copy()} className={BUTTON}>
              <CopyWords copied={copied} />
            </Button>
          </div>
        </div>
      )}
      <AlertDialog open={asked} onOpenChange={setAsked}>
        <AlertDialogContent aria-describedby={undefined} className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Stop sharing {name}?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void run(onStop)}>Stop sharing</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** One part of the card, and the way to all of it. */
export function Row({ title, line, onOpen }: { title: string; line: string; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-[14px] leading-5 transition-colors outline-none hover:bg-casuro-dark/[0.03] focus-visible:bg-casuro-dark/[0.05]">
        <span className="min-w-0 flex-1">
          <span className="block">{title}</span>
          <span className="block truncate text-[13px] leading-[18px] text-casuro-dark/60">{line}</span>
        </span>
        <CaretRight aria-hidden className="size-3.5 shrink-0 text-casuro-dark/40" />
      </button>
    </li>
  );
}

/** One part: its entries, each to be changed or taken out, and a new one. */
function Page({ page, draft, onChange, onBack }: { page: Part | "about"; draft: Draft; onChange: (draft: Draft) => void; onBack: () => void }) {
  const title = page === "about" ? "Job" : PART[page].title;
  const off = page !== "about" && draft.off.includes(page);
  return (
    <>
      <div className="-mt-1 flex h-8 items-center gap-1 pr-9">
        <Button autoFocus variant="ghost" size="icon" aria-label="Back" onClick={onBack} className="-ml-1.5 size-8 rounded-full">
          <CaretLeft className="size-4" />
        </Button>
        <span className="flex-1 truncate text-[15px] leading-5 font-medium">{title}</span>
        {page !== "about" && draft.parts[page].length > 0 && <Switch checked={!off} onCheckedChange={() => onChange(switched(draft, page))} aria-label={`Share ${title}`} />}
      </div>
      <div inert={off} className={cn("-mx-4 mt-3 h-[min(60dvh,460px)] overflow-y-auto px-4", off && "opacity-50")}>
        {page === "about" ? (
          <Fields fields={ABOUT} of={draft} onChange={(key, text) => onChange({ ...draft, [key]: text })} />
        ) : (
          <Entries part={page} draft={draft} onChange={onChange} />
        )}
      </div>
    </>
  );
}

function Entries({ part, draft, onChange }: { part: Part; draft: Draft; onChange: (draft: Draft) => void }) {
  const { one, fields } = PART[part];
  const entries = draft.parts[part];
  const put = (next: typeof entries) => onChange(withEntries(draft, part, next));
  const [added, setAdded] = useState(-1);
  return (
    <div className="flex flex-col items-start gap-2">
      {entries.map((entry, i) => (
        <div key={i} className="relative w-full">
          <Fields fields={fields} of={entry} begun={i === added} onChange={(key, text) => put(entries.map((e, j) => (j === i ? { ...e, [key]: text } : e)))} />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove this ${one}`}
            onClick={() => {
              setAdded(-1);
              put(entries.filter((_, j) => j !== i));
            }}
            className="absolute top-1.5 right-1.5 size-7 rounded-full text-casuro-dark/50 hover:text-casuro-dark"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ))}
      <Button
        onClick={() => {
          setAdded(entries.length);
          put([...entries, emptyEntry(part)]);
        }}
        className={cn(BUTTON, QUIET)}
      >
        <Plus className="size-3.5" />
        Add {/^[aeiou]/.test(one) ? "an" : "a"} {one}
      </Button>
    </div>
  );
}

function Fields({ fields, of, begun, onChange }: { fields: readonly Field[]; of: object; /** Written in at once. */ begun?: boolean; onChange: (key: string, text: string) => void }) {
  const id = useId();
  const values = of as Record<string, string>;
  const alone = fields.length === 1;
  return (
    <div className="divide-y divide-casuro-dark/[0.06] overflow-hidden rounded-xl bg-casuro-muted">
      {fields.map(({ key, label, long, hint }, i) => (
        <div key={key} className={cn("px-3.5 py-2", i === 0 && "pr-10")}>
          {!alone && <label htmlFor={id + key} className="block text-[12px] leading-4 text-casuro-dark/60">{label}</label>}
          <textarea
            id={id + key}
            aria-label={alone ? label : undefined}
            rows={1}
            value={values[key]}
            placeholder={hint}
            autoFocus={begun && i === 0}
            onChange={(e) => onChange(key, long ? e.target.value : e.target.value.replace(/\n+/g, " "))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !long) e.preventDefault();
            }}
            className={cn("block field-sizing-content w-full resize-none bg-transparent text-[16px] leading-6 outline-none placeholder:text-casuro-dark/30 md:text-[14px] md:leading-5", long && "min-h-10")}
          />
        </div>
      ))}
    </div>
  );
}
