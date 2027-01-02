"use client";

import { useMutation } from "convex/react";
import { CircleNotch, Plus } from "@phosphor-icons/react/ssr";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { PICTURE_TYPES, squarePicture } from "@/lib/square-picture";
import { cn } from "@/lib/utils";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { AVATAR_STATES, refusalOf, type AvatarState, type Refusal } from "./avatar-draft";
import { DARK_BUTTON, Problem, STATE_LABELS, TILE } from "./avatar-maker";

// A mate's avatar from the person's own pictures, inside its window
// (./mate-dialog): one for each thing it is drawn doing, of which any one
// is enough. Nothing is made, so it costs nothing.

type Picture = { blob: Blob; url: string };

export function AvatarUpload({
  organizationId,
  onMade,
  onUse,
}: {
  organizationId: Id<"organizations">;
  /** An avatar is there; the window drops it again unless it is worn. */
  onMade: (avatarId: Id<"mateAvatars">) => void;
  onUse: (avatarId: Id<"mateAvatars">) => void;
}) {
  const uploadUrl = useMutation(api.mates.avatars.uploadUrl);
  const adopt = useMutation(api.mates.avatars.adopt);
  const [pictures, setPictures] = useState<Partial<Record<AvatarState, Picture>>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Refusal | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const into = useRef<AvatarState>("standing");
  const here = useRef(true);
  const urls = useRef<string[]>([]);
  useEffect(() => {
    const shown = urls.current;
    here.current = true;
    return () => {
      here.current = false;
      shown.splice(0).forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  /** Several at once go into the place that was pressed and the ones after it. */
  const add = async (chosen: File[]) => {
    setProblem(null);
    const places = AVATAR_STATES.slice(AVATAR_STATES.indexOf(into.current));
    for (const [i, file] of chosen.slice(0, places.length).entries()) {
      try {
        const blob = await squarePicture(file);
        if (!here.current) return;
        const url = URL.createObjectURL(blob);
        urls.current.push(url);
        setPictures((were) => ({ ...were, [places[i]]: { blob, url } }));
      } catch (e) {
        setProblem({ text: e instanceof Error ? e.message : "This picture could not be read", billing: false });
      }
    }
  };

  const first = AVATAR_STATES.map((state) => pictures[state]).find(Boolean);
  const use = async () => {
    if (!first || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      const sent = new Map<Blob, Id<"_storage">>();
      for (const { blob } of Object.values(pictures)) {
        const answer = await fetch(await uploadUrl({ organizationId }), { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
        if (!answer.ok) throw new Error("upload");
        sent.set(blob, ((await answer.json()) as { storageId: Id<"_storage"> }).storageId);
      }
      const of = (state: AvatarState) => sent.get((pictures[state] ?? first).blob)!;
      const id = await adopt({ organizationId, words: "", standing: of("standing"), laptop: of("laptop"), phone: of("phone") });
      onMade(id);
      if (here.current) onUse(id);
    } catch (e) {
      setProblem(refusalOf(e, "The pictures could not be uploaded"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <input
        ref={files}
        type="file"
        hidden
        multiple
        aria-label="Pictures"
        accept={PICTURE_TYPES.join()}
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          e.target.value = "";
          void add(chosen);
        }}
      />
      <ul className="grid grid-cols-3 gap-3">
        {AVATAR_STATES.map((state) => {
          const url = pictures[state]?.url;
          return (
            <li key={state} className="min-w-0">
              <button
                type="button"
                disabled={saving}
                aria-label={`${STATE_LABELS[state]}: ${url ? "change the picture" : "add a picture"}`}
                onClick={() => {
                  into.current = state;
                  files.current?.click();
                }}
                className={cn(
                  TILE,
                  "cursor-pointer text-casuro-dark/55 outline-hidden transition-colors hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/25 disabled:cursor-default",
                )}
              >
                {(url ?? first?.url) && (
                  // eslint-disable-next-line @next/next/no-img-element -- a picture of the person's, still in the browser
                  <img src={url ?? first?.url} alt="" className={cn("size-full object-cover", !url && "opacity-25")} draggable={false} />
                )}
                {!url && <Plus className="absolute size-5" />}
              </button>
              <p className="mt-1.5 flex h-7 items-center truncate pl-1 text-[13px] text-casuro-dark">{STATE_LABELS[state]}</p>
            </li>
          );
        })}
      </ul>
      {problem && <Problem {...problem} />}
      <DialogFooter>
        <Button type="button" disabled={!first || saving} onClick={() => void use()} className={DARK_BUTTON}>
          {saving && <CircleNotch className="size-4 animate-spin" />}
          Use
        </Button>
      </DialogFooter>
    </>
  );
}
