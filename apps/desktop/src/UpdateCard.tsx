import { useEffect, useState, type ReactNode } from "react";
import { version } from "../package.json";
import { X } from "./icons";
import { IconButton } from "./kit";
import { cn, remember } from "./lib";
import { sideRing } from "./SidebarSection";
import type { ReleaseNote, Update } from "./types";
import { installedNote, ours, readyNote } from "./whats-new";

const SEEN = "whats-new", CLOSED = "whats-new-closed";

/**
 * What is new, around the sidebar's update row (`children`), whose button is the card's: when a newer version is ready, and once
 * after it was installed. `fresh`: nobody has used the app on this Mac yet, so nothing in it is new to them.
 */
export function UpdateCard({ update, fresh, children }: { update?: Update; fresh: boolean; children: ReactNode }) {
  const [installed, setInstalled] = useState(() => { const seen = remember.get(SEEN); return fresh && !seen ? undefined : installedNote(version, seen); });
  useEffect(() => remember.set(SEEN, version), []);
  const [closed, setClosed] = useState(() => remember.get(CLOSED));
  const ready = readyNote(update, version);
  if (ready && ready.version !== closed) return <Card key={ready.version} note={ready} onClose={() => { remember.set(CLOSED, ready.version); setClosed(ready.version); }}>{children}</Card>;
  if (installed && !ready) return <><Card note={installed} onClose={() => setInstalled(undefined)} />{children}</>;
  return children;
}

function Card({ note, onClose, children }: { note: ReleaseNote; onClose: () => void; children?: ReactNode }) {
  const [broken, setBroken] = useState(false), picture = !broken && ours(note.picture), page = ours(note.url);
  return (
    <div className="mt-auto shrink-0 px-2 py-1.5 [&+div]:mt-0">
      <section aria-label="What's New" className="appear overflow-hidden rounded-lg border border-worktree-sidebar-border bg-background text-foreground">
        {/* In a low window the mates need the room more. */}
        {picture && <img src={picture} alt="" onError={() => setBroken(true)} className="aspect-video w-full border-b border-worktree-sidebar-border object-cover object-left-top [@media(max-height:620px)]:hidden" />}
        <div className="px-2.5 pt-2 pb-2">
          <div className="flex items-start gap-1">
            <h2 className="min-w-0 flex-1 pt-0.5 text-[13px] leading-5 font-medium text-pretty">{note.title}</h2>
            <IconButton label="Close" onClick={onClose} className="-mr-1"><X size={14} /></IconButton>
          </div>
          <p className="mt-1 line-clamp-3 text-xs leading-[18px] text-pretty text-muted-foreground">{note.text}</p>
          {page && <a href={page} target="_blank" rel="noreferrer" className={cn("mt-1.5 inline-block rounded-sm text-xs font-medium underline underline-offset-2", sideRing)}>What's new</a>}
        </div>
        {children}
      </section>
    </div>
  );
}
