import { useEffect, useRef, useState } from "react";
import { Loader } from "../icons";
import { Button, Confirm, Dialog, inputClass } from "../kit";
import { attempt, complain, errorText } from "../lib";
import { open } from "../panes";
import type { LessonFound } from "../types";
import { askLesson, erased, readShared, setLessons, useLessonAsked } from "./data";

const done = () => askLesson(null);

/** Once in the window: the dialogs askLesson asks for. */
export function LessonDialogs() {
  const asked = useLessonAsked(), api = window.api.mac?.lessons;
  if (!asked || !api) return null;
  if (asked.what === "link") return <FromLink key={asked.link} given={asked.link} />;
  const { id, title } = asked.lesson;
  if (asked.what === "unshare") return <Confirm title={`Stop sharing ${title}?`} yes="Stop sharing" onClose={done} onYes={async () => { if (await attempt(api.stopSharing(id))) { await readShared(); done(); } }} />;
  return <Confirm title={`Delete ${title}?`} yes="Delete" onClose={done} onYes={async () => { erased.add(id); if (await attempt(api.remove(id).then(setLessons))) done(); else erased.delete(id); }} />;
}

/** A lesson of somebody else: looked at first, and only then in the Library. Its words are only ever shown as words. */
function FromLink({ given }: { /** Missing: it is typed here. */ given?: string }) {
  const api = window.api.mac!.lessons, [link, setLink] = useState(given ?? ""), [found, setFound] = useState<LessonFound | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(given !== undefined), there = useRef(true);
  const look = async () => {
    setBusy(true); setError("");
    try { const lesson = await api.look(link); if (there.current) setFound(lesson); } catch (e) { if (there.current) setError(errorText(e)); }
    if (there.current) setBusy(false);
  };
  useEffect(() => { there.current = true; if (given !== undefined) void look(); return () => { there.current = false; }; }, []);
  const add = async (start: boolean) => {
    setBusy(true);
    try {
      const { id, list } = await api.add(link, found!);
      setLessons(list); done(); open({ lessonId: id });
      if (start) void attempt(api.start(id));
    } catch (e) { complain(e); setBusy(false); }
  };
  if (found) return (
    <Dialog key="found" title={found.title} whole form onClose={done}>
      <div className="min-h-0 flex-1 overflow-y-auto text-[13px] leading-5 [overflow-wrap:anywhere]">
        {found.description && <p className="mb-3 text-muted-foreground">{found.description}</p>}
        <ol className="list-decimal space-y-1.5 pl-5 marker:text-muted-foreground marker:tabular-nums">{found.steps.map((s, i) => <li key={i} className="pl-1">{s}</li>)}</ol>
      </div>
      <div className="mt-4 flex shrink-0 justify-end gap-1.5">
        <Button small kind="quiet" disabled={busy} onClick={() => void add(false)}>Add to Library</Button>
        <Button small disabled={busy} onClick={() => void add(true)}>Start</Button>
      </div>
    </Dialog>
  );
  const trouble = error && <p role="alert" data-selectable className="text-[13px] leading-5 text-destructive">{error}</p>;
  if (given !== undefined) return (
    <Dialog key="given" title="Lesson" onClose={done}>
      {trouble ? <>{trouble}<div className="mt-4 flex justify-end"><Button small kind="quiet" onClick={done} data-focus>Close</Button></div></>
        : <div role="status" aria-label="Opening the lesson" className="flex h-16 items-center justify-center text-muted-foreground"><Loader size={18} className="animate-spin motion-reduce:animate-none" /></div>}
    </Dialog>
  );
  return (
    <Dialog key="typed" title="Add from link" onClose={done}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (link.trim() && !busy) void look(); }}>
        <input data-focus aria-label="Link" placeholder="Link" autoComplete="off" spellCheck={false} value={link} readOnly={busy} onChange={(e) => { setLink(e.target.value); setError(""); }} className={inputClass} />
        {trouble}
        <Button small type="submit" disabled={busy || !link.trim()} className="ml-auto">Open</Button>
      </form>
    </Dialog>
  );
}
