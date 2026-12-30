import { useSyncExternalStore } from "react";
import { Dialog } from "../kit";
import { showPanel, useMate } from "../panes";
import NotesPanel from "./NotesPanel";

let wanted: string | null = null;
const listeners = new Set<() => void>();
const set = (mateId: string | null) => { wanted = mateId; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Opens a mate's notes over its panel (RightPanel.tsx draws them). */
export function openNotes(mateId: string) { set(mateId); showPanel("home", mateId); }

export function NotesDialog({ mateId }: { mateId: string }) {
  const open = useSyncExternalStore(subscribe, () => wanted) === mateId, mate = useMate(mateId);
  if (!open || !mate) return null;
  return <Dialog title={`${mate.name}'s notes`} wide onClose={() => set(null)}><div className="-mx-4 -mb-4 [&_textarea]:pl-4 h-[min(420px,60vh)] border-t border-line"><NotesPanel mateId={mateId} /></div></Dialog>;
}
