"use client";

import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { ArrowClockwise, ArrowLeft, ArrowUp, CircleNotch, Plus, Warning, X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { AVATAR_DRAFTS, AVATAR_REFERENCES_MAX, AVATAR_WORDS_MAX } from "../../../convex/lib/avatarStyle";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { BILLING_PATH } from "@/lib/account-selection";
import { cn } from "@/lib/utils";
import {
  AVATAR_STATES,
  REFERENCE_TYPES,
  addReferences,
  pickedDraft,
  refusalFrom,
  refusalOf,
  type AvatarState,
  type Refusal,
} from "./avatar-draft";

// Making a mate an avatar of its own, inside its window (./mate-dialog):
// say who it is, pictures along with the words if there are any; pick one
// of four drafts; see it standing, at its laptop and on a call, any of
// which can be drawn again. The server draws (convex/mates/avatars.ts), and
// everything here follows its row live. What is made and not used is
// dropped by the window.

export const STATE_LABELS: Record<AvatarState, string> = { standing: "Standing", laptop: "Working", phone: "On a call" };

export const DARK_BUTTON = "rounded-full bg-casuro-dark px-5 text-casuro-dark-foreground hover:bg-casuro-dark/90";
export const TILE = "relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-[28%] bg-casuro-muted";

type Reference = { file: File; storageId?: Id<"_storage"> };

export function AvatarMaker({
  organizationId,
  onMade,
  onUse,
}: {
  organizationId: Id<"organizations">;
  /** An avatar was begun: the window drops it unless it is used. */
  onMade: (avatarId: Id<"mateAvatars">) => void;
  onUse: (avatarId: Id<"mateAvatars">) => void;
}) {
  const start = useMutation(api.mates.avatars.start);
  const redraft = useMutation(api.mates.avatars.redraft);
  const choose = useMutation(api.mates.avatars.choose);
  const again = useMutation(api.mates.avatars.again);
  const uploadUrl = useMutation(api.mates.avatars.uploadUrl);

  const [avatarId, setAvatarId] = useState<Id<"mateAvatars"> | null>(null);
  const made = useQuery(api.mates.avatars.get, avatarId ? { avatarId } : "skip");
  const [step, setStep] = useState<"drafts" | "states">("drafts");
  const [words, setWords] = useState("");
  const [references, setReferences] = useState<Reference[]>([]);
  const [pick, setPick] = useState<number | null>(null);
  // The draft the states were made from: going back and on again with the
  // same one is not made, or paid for, twice.
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState<"sending" | "choosing" | null>(null);
  const [problem, setProblem] = useState<Refusal | null>(null);

  // Closed while the references were still going up: nothing is begun.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const drafting = busy === "sending" || made?.status === "drafting";
  const drafts = busy === "sending" ? [] : (made?.drafts ?? []);
  const picked = pickedDraft(drafts, pick);
  const failed = made?.status === "failed" && !drafting ? refusalFrom(made.error || "The pictures could not be made") : null;
  const shown = problem ?? failed;
  const showDrafts = drafting || drafts.some(Boolean);

  const upload = async (reference: Reference): Promise<Reference & { storageId: Id<"_storage"> }> => {
    if (reference.storageId) return { ...reference, storageId: reference.storageId };
    const response = await fetch(await uploadUrl({ organizationId }), {
      method: "POST",
      headers: { "Content-Type": reference.file.type },
      body: reference.file,
    });
    if (!response.ok) throw new Error(`The picture was not taken (${response.status})`);
    const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
    return { ...reference, storageId };
  };

  const canSend = (words.trim().length > 0 || references.length > 0) && !drafting && busy === null;
  const send = async () => {
    if (!canSend) return;
    setBusy("sending");
    setProblem(null);
    try {
      const uploaded = await Promise.all(references.map(upload));
      if (!open.current) return;
      setReferences(uploaded);
      const ask = { words: words.trim(), references: uploaded.map((r) => r.storageId) };
      if (avatarId && made) await redraft({ avatarId, ...ask });
      else {
        const id = await start({ organizationId, ...ask });
        // Told even when this window has closed meanwhile, so it is dropped.
        onMade(id);
        setAvatarId(id);
      }
      setPick(null);
      setChosen(null);
    } catch (e) {
      setProblem(refusalOf(e, "The pictures could not be made"));
    } finally {
      setBusy(null);
    }
  };

  const next = async () => {
    if (!avatarId || picked === null) return;
    if (picked === chosen) return setStep("states");
    setBusy("choosing");
    setProblem(null);
    try {
      await choose({ avatarId, pick: picked });
      setChosen(picked);
      // The server lets go of the references once a draft is chosen.
      setReferences((now) => now.map(({ file }) => ({ file })));
      setStep("states");
    } catch (e) {
      setProblem(refusalOf(e, "That one could not be chosen"));
    } finally {
      setBusy(null);
    }
  };

  const redo = async (state: AvatarState) => {
    if (!avatarId) return;
    setProblem(null);
    try {
      await again({ avatarId, state });
    } catch (e) {
      setProblem(refusalOf(e, "It could not be made again"));
    }
  };

  if (step === "states" && made) {
    // The other two are begun once the full picture of the draft is there;
    // until then standing is still on its way, whatever stands in for it.
    const settling = made.states.laptop.status === "making" && made.states.phone.status === "making";
    return (
      <>
        <ul className="grid grid-cols-3 gap-3">
          {AVATAR_STATES.map((state) => {
            const drawn = made.states[state];
            const making = !drawn || drawn.status === "making";
            const label = STATE_LABELS[state];
            return (
              <li key={state} className="min-w-0">
                <Tile url={making ? null : drawn.url} making={making} label={label} />
                <div className="mt-1.5 flex h-7 items-center justify-between gap-1 pl-1">
                  <span className="truncate text-[13px] text-casuro-dark">{label}</span>
                  {!making && !(state === "standing" && settling) && (
                    <button
                      type="button"
                      onClick={() => void redo(state)}
                      title={drawn.status === "failed" ? "Try again" : "Make again"}
                      aria-label={`${label}: ${drawn.status === "failed" ? "try again" : "make again"}`}
                      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-casuro-dark/55 outline-hidden transition-colors hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20"
                    >
                      <ArrowClockwise className="size-3.5" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {problem && <Problem {...problem} />}
        <DialogFooter className="flex-row items-center justify-between sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setProblem(null);
              setStep("drafts");
            }}
            className="-ml-3 gap-2 rounded-full text-casuro-dark/60 hover:bg-casuro-muted hover:text-casuro-dark"
          >
            <ArrowLeft className="size-4" />
            Back
          </Button>
          <Button
            type="button"
            disabled={!made.states.standing?.url}
            onClick={() => avatarId && onUse(avatarId)}
            className={DARK_BUTTON}
          >
            Use
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      {showDrafts && (
        <div className="grid grid-cols-4 gap-3" role="radiogroup" aria-label="Drafts">
          {Array.from({ length: AVATAR_DRAFTS }, (_, i) => {
            const url = drafts[i] ?? null;
            const on = !drafting && picked === i;
            return (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`Draft ${i + 1}`}
                disabled={!url || drafting || busy !== null}
                onClick={() => setPick(i)}
                className={cn(
                  "rounded-[28%] outline-hidden ring-offset-2 ring-offset-background transition-shadow enabled:cursor-pointer focus-visible:ring-2 focus-visible:ring-casuro-dark/30",
                  on && "ring-2 ring-casuro-dark focus-visible:ring-casuro-dark",
                )}
              >
                <Tile url={url} making={!url && drafting} label="" />
              </button>
            );
          })}
        </div>
      )}
      <PromptBox
        words={words}
        onWords={setWords}
        references={references}
        onReferences={(files, refused) => {
          setReferences((now) => files.map((file) => now.find((r) => r.file === file) ?? { file }));
          setProblem(refused ? { text: refused, billing: false } : null);
        }}
        busy={drafting}
        canSend={canSend}
        onSend={() => void send()}
      />
      {shown && <Problem {...shown} />}
      {showDrafts && (
        <DialogFooter>
          <Button
            type="button"
            disabled={drafting || picked === null || busy !== null}
            onClick={() => void next()}
            className={DARK_BUTTON}
          >
            {busy === "choosing" && <CircleNotch className="size-4 animate-spin" />}
            Next
          </Button>
        </DialogFooter>
      )}
    </>
  );
}

/** One picture on its quiet square: turning while it is made, a mark when it was not. */
function Tile({ url, making, label }: { url?: string | null; making: boolean; label: string }) {
  return (
    <span className={TILE}>
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a picture from storage, already the size it is kept at
        <img src={url} alt={label} className="size-full object-cover" draggable={false} />
      ) : making ? (
        <CircleNotch className="size-5 animate-spin text-casuro-dark/45 motion-reduce:animate-none" aria-label="Being made" />
      ) : (
        <Warning className="size-5 text-casuro-dark/45" aria-label="Not made" />
      )}
    </span>
  );
}

export function Problem({ text, billing }: Refusal) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2 rounded-xl border px-3 py-2 text-xs",
        billing ? "border-casuro-yellow/40 bg-casuro-yellow/15 text-casuro-dark" : "border-destructive/20 bg-destructive/5 text-destructive",
      )}
    >
      <Warning weight="fill" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">
        {text}
        {billing && (
          <>
            {": "}
            <Link href={BILLING_PATH} className="font-semibold underline underline-offset-2">
              Billing
            </Link>
          </>
        )}
      </span>
    </div>
  );
}

/** The words and the pictures that go with them; picked, pasted or dropped in. */
function PromptBox({
  words,
  onWords,
  references,
  onReferences,
  busy,
  canSend,
  onSend,
}: {
  words: string;
  onWords: (words: string) => void;
  references: Reference[];
  onReferences: (files: File[], refused: string | null) => void;
  busy: boolean;
  canSend: boolean;
  onSend: () => void;
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const files = references.map((r) => r.file);
  const add = (picked: FileList) => {
    if (busy || picked.length === 0) return;
    const { files: kept, refused } = addReferences(files, [...picked]);
    onReferences(kept, refused);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    onSend();
  };
  const onPaste = (e: ClipboardEvent) => {
    if (e.clipboardData.files.length === 0) return;
    e.preventDefault();
    add(e.clipboardData.files);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    add(e.dataTransfer.files);
  };
  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      className="rounded-[18px] bg-background ring-1 ring-casuro-dark/12 transition-shadow duration-150 has-[textarea:focus-visible]:ring-casuro-dark/25"
    >
      {files.length > 0 && (
        <ul className="flex gap-3 px-3.5 pt-3.5">
          {files.map((file, i) => (
            <li key={`${file.name}-${file.lastModified}-${i}`} className="relative">
              <Thumb file={file} />
              <button
                type="button"
                disabled={busy}
                onClick={() => onReferences(files.filter((f) => f !== file), null)}
                aria-label={`Remove ${file.name}`}
                className="absolute -top-1.5 -right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full border border-casuro-dark/12 bg-background text-casuro-dark/70 outline-hidden hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20 disabled:hidden"
              >
                <X className="size-2.5" weight="bold" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <label htmlFor={id} className="sr-only">
        What it looks like
      </label>
      <textarea
        id={id}
        autoFocus
        rows={3}
        maxLength={AVATAR_WORDS_MAX}
        value={words}
        readOnly={busy}
        onChange={(e) => onWords(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        placeholder="A sleepy otter in a yellow raincoat"
        className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 text-[15px] leading-relaxed text-casuro-dark outline-none [field-sizing:content] min-h-[84px] placeholder:text-casuro-dark/35"
      />
      <div className="flex items-center justify-between px-2 pb-2">
        <button
          type="button"
          disabled={busy || files.length >= AVATAR_REFERENCES_MAX}
          onClick={() => picker.current?.click()}
          title="Add a picture"
          aria-label="Add a picture"
          className="flex size-8 cursor-pointer items-center justify-center rounded-full text-casuro-dark/55 outline-hidden transition-colors hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20 disabled:cursor-default disabled:opacity-40"
        >
          <Plus className="size-4" />
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={REFERENCE_TYPES.join(",")}
          onChange={(e) => {
            if (e.target.files) add(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          disabled={!canSend}
          onClick={onSend}
          title="Make (Enter)"
          aria-label={busy ? "Making" : "Make"}
          className={cn(
            "flex size-8 items-center justify-center rounded-full outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-casuro-dark/30",
            canSend || busy ? "bg-casuro-dark text-casuro-dark-foreground" : "bg-casuro-muted text-casuro-dark/35",
            canSend && "cursor-pointer hover:bg-casuro-dark/85",
          )}
        >
          {busy ? <CircleNotch className="size-4 animate-spin" /> : <ArrowUp className="size-4" weight="bold" />}
        </button>
      </div>
    </div>
  );
}

function Thumb({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- an object URL is an outside resource this effect makes and revokes
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return (
    <span className="block size-12 overflow-hidden rounded-xl bg-casuro-muted">
      {/* eslint-disable-next-line @next/next/no-img-element -- an object URL preview, nothing for next/image to optimise */}
      {url && <img src={url} alt={file.name} className="size-full object-cover" />}
    </span>
  );
}
