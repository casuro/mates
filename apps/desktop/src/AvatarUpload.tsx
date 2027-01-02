// A mate's own avatar from the person's pictures: one for each thing it is drawn doing, of which any one is enough.
import { useEffect, useRef, useState } from "react";
import { PICTURE_TYPES, squarePicture } from "../../web/src/lib/square-picture";
import { STATES, Tile } from "./AvatarMaker";
import { drop } from "./avatars";
import { Plus } from "./icons";
import { Button, Dialog } from "./kit";
import { cn, errorText } from "./lib";
import type { AvatarState, MateAvatar } from "./types";

type Picture = { bytes: Uint8Array; url: string };

export function AvatarUpload({ onClose, onDone }: { onClose: () => void; onDone: (avatar: MateAvatar) => void }) {
  const [pictures, setPictures] = useState<Partial<Record<AvatarState, Picture>>>({}), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string>();
  const files = useRef<HTMLInputElement>(null), into = useRef(0), kept = useRef<{ gone?: boolean; urls: string[] }>({ urls: [] });
  useEffect(() => { const mine = kept.current; mine.gone = false; return () => { mine.gone = true; mine.urls.splice(0).forEach((u) => URL.revokeObjectURL(u)); }; }, []);

  /** Several at once go into the place that was pressed and the ones after it. */
  const add = async (chosen: File[]) => {
    setProblem(undefined);
    const places = STATES.slice(into.current);
    for (const [i, file] of chosen.slice(0, places.length).entries()) {
      try {
        const picture = await squarePicture(file), bytes = new Uint8Array(await picture.arrayBuffer());
        if (kept.current.gone) return;
        const url = URL.createObjectURL(picture);
        kept.current.urls.push(url);
        setPictures((were) => ({ ...were, [places[i][0]]: { bytes, url } }));
      } catch (e) { setProblem(errorText(e)); }
    }
  };
  const first = STATES.map(([at]) => pictures[at]).find(Boolean);
  const use = async () => {
    setBusy(true); setProblem(undefined);
    try {
      const made = await window.api.avatars!.own(Object.fromEntries(STATES.flatMap(([at]) => (pictures[at] ? [[at, pictures[at].bytes]] : []))));
      if (kept.current.gone) drop(made.id); else onDone(made);
    } catch (e) { setProblem(errorText(e)); setBusy(false); }
  };

  return (
    <Dialog title="Avatar" form over onClose={onClose}>
      <input ref={files} type="file" hidden multiple aria-label="Pictures" accept={PICTURE_TYPES.join()} onChange={(e) => { const chosen = [...(e.target.files ?? [])]; e.target.value = ""; void add(chosen); }} />
      <div className="grid shrink-0 grid-cols-3 gap-3 pt-1">
        {STATES.map(([at, label], i) => {
          const url = pictures[at]?.url;
          return (
            <div key={at} className="min-w-0">
              <button type="button" disabled={busy} aria-label={`${label}: ${url ? "change the picture" : "add a picture"}`} onClick={() => { into.current = i; files.current?.click(); }} className="group relative block rounded-[28%] focus-visible:outline-offset-2">
                <span className={cn("block", !url && first && "opacity-35")}><Tile size={138} url={url ?? first?.url} /></span>
                {!url && <span className="absolute inset-0 flex items-center justify-center text-muted-foreground group-hover:text-foreground"><Plus size={18} /></span>}
              </button>
              <div className="mt-1.5 flex h-6 items-center pl-1"><span className="truncate text-[13px]">{label}</span></div>
            </div>
          );
        })}
      </div>
      {problem && <p role="alert" className="mt-3 shrink-0 text-[13px] leading-5 [overflow-wrap:anywhere] text-destructive">{problem}</p>}
      <div className="mt-4 flex shrink-0 justify-end"><Button className="h-8 px-3" disabled={!first || busy} onClick={() => void use()}>Use</Button></div>
    </Dialog>
  );
}
