"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChatCircle } from "@phosphor-icons/react/dist/ssr/ChatCircle";
import { Trash } from "@phosphor-icons/react/dist/ssr/Trash";
import { toast } from "sonner";
import { ScrollText } from "@/components/mates/scroll-text";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { COLUMN_LABEL, age, handOver, stateLine } from "@/lib/board-view";
import { BOARD_LIMITS, type AssigneeInput, type BoardPeople, type Card, type Project } from "@/lib/project-board";
import { cn } from "@/lib/utils";
import { AssigneePicker } from "./assignee-picker";
import { said } from "./said";
import { StateLine } from "./state-line";
import { ProjectPicker } from "./project-picker";
import { WhoFace } from "./who";

// One card, opened from its board: what it is,
// who made it, who does it, how that is going and what came back.

export type CardPatch = { title?: string; notes?: string; assignee?: AssigneeInput | null };

type Actions = {
  /** Each settles when the server has answered, and rejects when it refused. */
  onUpdate: (patch: CardPatch) => Promise<unknown>;
  onStart: () => Promise<unknown>;
  /** Left out for someone who may not remove the card. */
  onRemove?: () => Promise<unknown>;
  onOpenChat?: () => void;
  /** For a card in the default project or an Inbox: moves it to one of `projects`. */
  onMove?: (projectId: string) => Promise<unknown>;
  projects?: Project[];
  /** The name of the project it is in. */
  from?: string;
  /** The ids of the reader's own mates and agents, which only they can start. */
  own: ReadonlySet<string>;
};

export function CardSheet({
  card,
  people,
  onClose,
  ...actions
}: Actions & {
  /** The open card, or null when none is. */
  card: Card | null;
  people: BoardPeople | undefined;
  onClose: () => void;
}) {
  // The last card stays drawn while the sheet slides away.
  const [shown, setShown] = useState(card);
  if (card && card !== shown) setShown(card);
  const content = useRef<HTMLDivElement>(null);

  return (
    <Sheet
      open={card !== null}
      onOpenChange={(open) => {
        if (open) return;
        // Leaves the field being typed in, which saves it.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        onClose();
      }}
    >
      <SheetContent
        ref={content}
        className="w-full gap-0 outline-hidden data-[state=closed]:duration-200 data-[state=open]:duration-300 sm:max-w-md"
        // Not the title: a phone would open its keyboard over the card.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus();
        }}
      >
        {shown && <CardBody key={shown._id} card={shown} live={card !== null} people={people} onClose={onClose} {...actions} />}
      </SheetContent>
    </Sheet>
  );
}

function CardBody({
  card,
  live,
  people,
  onClose,
  onUpdate,
  onStart,
  onRemove,
  onOpenChat,
  onMove,
  projects,
  from = "",
  own,
}: Actions & { card: Card; live: boolean; people: BoardPeople | undefined; onClose: () => void }) {
  // The handler that belongs to this card: once the sheet is closing, the
  // board's handlers may already mean another card, or none.
  const update = useRef(onUpdate);
  useEffect(() => {
    if (live) update.current = onUpdate;
  }, [live, onUpdate]);
  const saveTitle = useCallback((title: string) => update.current({ title }), []);
  const saveNotes = useCallback((notes: string) => update.current({ notes }), []);

  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      return true;
    } catch (e) {
      toast.error(said(e, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const state = stateLine(card);
  const start = handOver(card, own);
  const work = card.work;
  const chat = work?.chat && onOpenChat;
  // The server gives a card to no one else while it is being worked on.
  const doer = work && work.state !== "done" && work.state !== "failed" ? card.assignee : undefined;
  // A job from someone else's chat: its brief is theirs, and is not sent here.
  const notesWithheld = card.notes === undefined && card.creator.kind === "mate" && !!work && !work.chat;

  return (
    <>
      <SheetTitle className="sr-only">{card.title}</SheetTitle>
      <SheetDescription className="sr-only">Card in {COLUMN_LABEL[card.column]}</SheetDescription>

      <div className="flex h-12 shrink-0 items-center px-5 text-xs font-medium text-muted-foreground">{COLUMN_LABEL[card.column]}</div>

      <div className="my-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-6">
        <DraftField
          label="Title"
          draftKey={`${card._id}:title`}
          saved={card.title}
          save={saveTitle}
          max={BOARD_LIMITS.TITLE_MAX}
          required
          singleLine
          className="-mx-2 w-[calc(100%+1rem)] rounded-lg px-2 py-1 text-lg leading-7 font-semibold tracking-tight hover:bg-casuro-muted/60 focus:bg-casuro-muted"
        />

        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-y-1 text-sm">
          {onMove && !!projects?.length && (
            <>
              <dt className="text-muted-foreground">Project</dt>
              <dd className="min-w-0">
                <ProjectPicker
                  from={from}
                  projects={projects}
                  disabled={busy}
                  onPick={(projectId) => void run(() => onMove(projectId), "Could not move the card").then((moved) => moved && onClose())}
                />
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">Created by</dt>
          <dd className="flex h-8 min-w-0 items-center gap-2 px-2">
            <WhoFace who={card.creator} size={20} />
            <span className="min-w-0 truncate">{card.creator.name}</span>
            <Age from={card.createdAt} />
          </dd>
          <dt className="text-muted-foreground">Assigned to</dt>
          <dd className="min-w-0">
            {doer ? (
              <span className="flex h-8 items-center gap-2 px-2">
                <WhoFace who={doer} size={20} />
                <span className="min-w-0 truncate">{doer.name}</span>
              </span>
            ) : (
              <AssigneePicker
                value={card.assignee}
                people={people}
                onChange={(who) =>
                  void run(() => onUpdate({ assignee: who && { kind: who.kind, id: who.id } }), "Could not change who does it")
                }
              />
            )}
          </dd>
        </dl>

        {state && (
          <div
            aria-live="polite"
            className={cn(
              "rounded-xl px-3.5 py-2.5",
              state.tone === "waiting" ? "bg-casuro-yellow/15" : state.tone === "failed" ? "bg-destructive/10" : "bg-casuro-muted",
            )}
          >
            <StateLine card={card} whole className="text-[13px] leading-5" />
          </div>
        )}

        {!notesWithheld && (
          <section>
            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Notes</h3>
            <DraftField
              label="Notes"
              draftKey={`${card._id}:notes`}
              saved={card.notes ?? ""}
              save={saveNotes}
              max={BOARD_LIMITS.NOTES_MAX}
              className="min-h-24 w-full rounded-xl bg-casuro-muted px-3.5 py-2.5 text-base leading-6 focus:ring-1 focus:ring-casuro-dark/25 md:text-sm"
            />
          </section>
        )}

        {work?.result && (
          <section>
            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Result</h3>
            {/* Plain text: an agent outside Casuro may have written it. */}
            <ScrollText text={work.result} className="max-h-96 text-sm leading-6" />
          </section>
        )}
      </div>

      {(start || chat || onRemove) && (
        <div className="flex shrink-0 items-center gap-2 border-t border-casuro-dark/10 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {start && (
            <Button type="button" variant="casuroDark" disabled={busy} onClick={() => void run(onStart, "Could not start it")}>
              {start}
            </Button>
          )}
          {chat && (
            <Button type="button" variant="outline" onClick={chat} className="gap-1.5 rounded-full shadow-none">
              <ChatCircle aria-hidden className="size-4" />
              Open chat
            </Button>
          )}
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Remove card"
              title="Remove"
              onClick={() => setRemoving(true)}
              className="ml-auto rounded-full text-muted-foreground"
            >
              <Trash aria-hidden className="size-4" />
            </Button>
          )}
        </div>
      )}

      {onRemove && (
        <AlertDialog open={removing} onOpenChange={(open) => !busy && setRemoving(open)}>
          <AlertDialogContent className="rounded-3xl sm:max-w-sm">
            <AlertDialogHeader>
              <AlertDialogTitle>Remove this card?</AlertDialogTitle>
              <AlertDialogDescription className="line-clamp-2 break-words">{card.title}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy} className="rounded-full shadow-none">
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                className="rounded-full bg-destructive text-white hover:bg-destructive/90"
                onClick={(event) => {
                  event.preventDefault();
                  void run(onRemove, "Could not remove it").then((removed) => {
                    if (!removed) return;
                    setRemoving(false);
                    onClose();
                  });
                }}
              >
                Remove
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/** Text typed and not yet on the server, by card and field: it outlives a closed sheet when a save fails. */
const unsaved = new Map<string, string>();

/** What leaving a field sends, or null when there is nothing to: unchanged, or empty where it may not be. */
export function textToSave(draft: string | undefined, saved: string, required: boolean): string | null {
  if (draft === undefined) return null;
  const text = draft.trim();
  return text === saved.trim() || (required && !text) ? null : text;
}

/**
 * A text of the card, edited in place. What is typed stays on screen
 * whatever arrives meanwhile, is saved on leaving the field or the sheet,
 * and is let go only once the server has it.
 */
function DraftField({
  label,
  draftKey,
  saved,
  save,
  max,
  required = false,
  singleLine = false,
  className,
}: {
  label: string;
  draftKey: string;
  saved: string;
  save: (text: string) => Promise<unknown>;
  max: number;
  required?: boolean;
  singleLine?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState(() => unsaved.get(draftKey));
  const savedNow = useRef(saved);
  useEffect(() => {
    savedNow.current = saved;
  }, [saved]);
  const sending = useRef<string | null>(null);

  const type = (text: string) => {
    unsaved.set(draftKey, text);
    setDraft(text);
  };

  const flush = useCallback(async () => {
    const typed = unsaved.get(draftKey);
    const letGo = () => {
      // Typed on since: that is still to be saved.
      if (unsaved.get(draftKey) !== typed) return;
      unsaved.delete(draftKey);
      setDraft(undefined);
    };
    const text = textToSave(typed, savedNow.current, required);
    if (text === null) return letGo();
    if (sending.current === text) return;
    sending.current = text;
    try {
      await save(text);
      letGo();
    } catch (e) {
      toast.error(said(e, "Could not save"));
    } finally {
      if (sending.current === text) sending.current = null;
    }
  }, [draftKey, required, save]);

  // Closed by something other than leaving the field: saved all the same.
  useEffect(() => () => void flush(), [flush]);

  return (
    <textarea
      aria-label={label}
      value={draft ?? saved}
      rows={1}
      maxLength={max}
      onChange={(event) => type(singleLine ? event.target.value.replace(/\s*\n\s*/g, " ") : event.target.value)}
      onBlur={() => void flush()}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        if (singleLine || event.metaKey || event.ctrlKey) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      className={cn("block field-sizing-content resize-none text-casuro-dark outline-hidden transition-colors", className)}
    />
  );
}

function Age({ from }: { from: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time dateTime={new Date(from).toISOString()} title={new Date(from).toLocaleString()} className="shrink-0 text-xs text-muted-foreground">
      {age(now - from)}
    </time>
  );
}
