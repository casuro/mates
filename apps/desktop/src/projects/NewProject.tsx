import { useRef, useState } from "react";
import { Button, Dialog, inputClass, Keys, Segments } from "../kit";
import { cn, complain } from "../lib";
import type { Project } from "../types";
import { BOARD_LIMITS, type BoardVisibility } from "./board";

type Input = { name: string; visibility: BoardVisibility };

type Props = { /** One there is, to be renamed: who sees it is settled. */ project?: Pick<Project, "name">; onClose: () => void; /** Rejects, or answers false, when it was not saved: what was typed then stays. */ onCreate: (input: Input) => Promise<unknown> };

export function NewProject({ open, ...props }: Props & { open: boolean }) {
  return open ? <Form {...props} /> : null;
}

function Form({ project, onClose, onCreate }: Props) {
  const [name, setName] = useState(project?.name ?? ""), [visibility, setVisibility] = useState<BoardVisibility>("team");
  const [busy, setBusy] = useState(false), making = useRef(false), ready = !!name.trim() && !busy;
  const make = async () => {
    if (!name.trim() || making.current) return;
    making.current = true; setBusy(true);
    try { if (await onCreate({ name: name.trim(), visibility }) !== false) { onClose(); return; } } catch (e) { complain(e); }
    making.current = false; setBusy(false);
  };
  return (
    <Dialog title={project ? "Rename" : "New project"} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void make(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing) { e.preventDefault(); void make(); } }}>
        <input data-focus aria-label="Name" placeholder="Name" autoComplete="off" spellCheck={false} value={name} maxLength={BOARD_LIMITS.PROJECT_NAME_MAX} onChange={(e) => setName(e.target.value)} className={cn(inputClass, "h-8")} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!project && <Segments label="Who sees it" value={visibility} onChange={setVisibility} options={[{ id: "team", label: "Team" }, { id: "me", label: "Only me" }]} />}
          <Button type="submit" disabled={!ready} className="ml-auto h-8 px-3">{project ? "Save" : "Create"}<Keys /></Button>
        </div>
      </form>
    </Dialog>
  );
}
