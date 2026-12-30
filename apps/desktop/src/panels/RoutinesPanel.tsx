import { useEffect, useRef, useState, type ReactNode, type SelectHTMLAttributes } from "react";
import { useCan } from "../cloud";
import { Check, ChevronDown, Pencil, Play, Plus, Trash } from "../icons";
import { areaClass, Button, IconButton, inputClass as fill, Switch } from "../kit";
import { cn, errorText, soon, useNow, when } from "../lib";
import { showPanel, useMate } from "../panes";
import type { Routine, Schedule } from "../types";
import { SignInHere, useEnded, useStill } from "./ended";

/** Opens the panel with the form of one routine, or of a new one. */
let wanted: { mateId: string; what: string } | null = null;
export function openRoutine(mateId: string, what: string) { wanted = { mateId, what }; showPanel("routines", mateId); }

/** The list alone: what is around it scrolls and pads it (RightPanel.tsx, RoutinesPage.tsx). */
export default function RoutinesPanel({ mateId }: { mateId: string; covered?: boolean }) {
  return <Routines key={mateId} mateId={mateId} />;
}

const edge = "border border-input bg-background! dark:bg-input/30!", inputClass = cn(fill, edge);
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** Written and started by hand: any that runs on this Mac, also while its mate is in the cloud. */
export const canWrite = (r: Routine, write: boolean) => (r.home ? r.home === "mac" : write);
const Problem = ({ children, className }: { children: ReactNode; className?: string }) => <p role="alert" data-selectable className={cn("text-[12px] leading-4 break-words text-destructive", className)}>{children}</p>;

function Routines({ mateId }: { mateId: string }) {
  const can = useCan(mateId), home = useMate(mateId)?.home, ended = useEnded(), still = useStill(home), write = can.writeRoutines && !still;
  const [list, setList] = useState<Routine[] | null>(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const [editing, setEditing] = useState<Routine | "new" | null>(null);
  const add = useRef<HTMLButtonElement>(null), back = useRef<string | null>(null), box = useRef<HTMLDivElement>(null);
  useNow(60_000); // the weekday goes from a time once its day comes

  useEffect(() => {
    let heard = false, gone = false;
    const off = window.api.onRoutines((id, next) => { if (id === mateId) { heard = true; setError(""); setList(next); } });
    window.api.routines(mateId).then(
      (first) => { if (!heard && !gone) { setError(""); setList(first); } },
      (e) => { if (!heard && !gone) setError(errorText(e)); },
    );
    return () => { gone = true; off(); };
  }, [mateId, tries, still]);

  const [first] = useState(() => (wanted?.mateId === mateId ? wanted.what : null)), asked = useRef(first);
  useEffect(() => { wanted = null; }, []);
  useEffect(() => {
    if (!list || !asked.current) return;
    const what = asked.current === "new" ? "new" : list.find((r) => r.id === asked.current);
    asked.current = null;
    if (what) { back.current = what === "new" ? "" : what.id; setEditing(what); }
  }, [list]);

  // The keyboard goes back to what opened the form.
  useEffect(() => {
    if (editing || back.current === null) return;
    const id = back.current;
    back.current = null;
    (box.current?.querySelector<HTMLElement>(`[data-edit="${CSS.escape(id)}"]`) ?? add.current)?.focus();
  }, [editing]);

  if (!list) return error && still ? <SignInHere className="py-2" /> : error ? (
    <div className="flex items-start gap-2 px-2"><Problem className="flex-1 leading-6!">{error}</Problem><Button kind="quiet" small onClick={() => setTries((n) => n + 1)}>Try again</Button></div>
  ) : <div aria-busy />;

  const open = (what: Routine | "new") => { back.current = what === "new" ? "" : what.id; setEditing(what); };
  const editId = editing && editing !== "new" ? editing.id : null;
  // Removed elsewhere while its form is open: what is written stays, and is saved as a new one.
  const lost = editId !== null && !list.some((r) => r.id === editId);
  const rows = lost ? [...list, editing as Routine] : list;
  return (
    <div ref={box} className="@container">
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            {r.id === editId
              ? <Form mateId={mateId} routine={r} id={lost ? undefined : r.id} onDone={() => setEditing(null)} />
              : <Row mateId={mateId} routine={r} still={ended && (r.home ?? home) === "cloud"} write={canWrite(r, write)} canEdit={!editing} onEdit={() => open(r)} onRemoved={() => add.current?.focus()} />}
          </li>
        ))}
      </ul>
      {!write ? !list.length && <p className="px-2 py-1 leading-5 text-muted-foreground">No routines</p> : editing === "new" ? <Form mateId={mateId} onDone={() => setEditing(null)} /> : (
        <button ref={add} type="button" disabled={!!editing} onClick={() => open("new")} className={"flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"}>
          <Plus size={14} />Add a routine
        </button>
      )}
    </div>
  );
}

// A name and what goes with it: under it, or beside it where there is room.
const words = "min-w-0 flex-1 @md:flex @md:items-baseline @md:gap-2";

function Row({ mateId, routine: r, still, write, canEdit, onEdit, onRemoved }: { mateId: string; routine: Routine; still: boolean; write: boolean; canEdit: boolean; onEdit: () => void; onRemoved: () => void }) {
  const [asking, setAsking] = useState(false), [busy, setBusy] = useState(false), [started, setStarted] = useState(false), [error, setError] = useState("");
  const remove = useRef<HTMLSpanElement>(null), asked = useRef(false);
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => setStarted(false), 2500);
    return () => clearTimeout(t);
  }, [started]);
  useEffect(() => {
    if (asking) asked.current = true;
    else if (asked.current) { asked.current = false; remove.current?.querySelector("button")?.focus(); }
  }, [asking]);

  const run = async (work: () => Promise<void>, then?: () => void) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); then?.(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const pause = (paused: boolean) => run(() => window.api.saveRoutine(mateId, { id: r.id, name: r.name, task: r.task, schedule: r.schedule, paused }));
  if (asking) return (
    <div role="group" aria-label={`Remove ${r.name}?`} className="flex h-10 items-center gap-1 rounded-sm bg-accent px-2 @md:h-8"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setAsking(false); } }}>
      <div className={words}><h3 title={r.name} className="truncate">{r.name}</h3><p className="text-[12px] leading-4 whitespace-nowrap text-muted-foreground">Remove it?</p></div>
      <Button kind="plain" small autoFocus onClick={() => setAsking(false)}>Cancel</Button>
      <Button kind="danger" small disabled={busy} onClick={() => void run(() => window.api.removeRoutine(mateId, r.id), onRemoved)}>Remove</Button>
    </div>
  );
  // What can be done with it lies over the time while the pointer or the keyboard is on the row.
  return (
    <div className="group relative rounded-sm hover:bg-accent has-[:focus-visible]:bg-accent">
      <div className="flex h-10 items-center gap-2 px-2 @md:h-8">
        <div className={cn(words, r.paused && "text-muted-foreground")}>
          <h3 title={r.name} className="truncate">{r.name}</h3>
          <p className="truncate text-[12px] leading-4 text-muted-foreground @md:min-w-0 @md:shrink-[2]">{r.said}</p>
        </div>
        <span className="relative flex h-full shrink-0 items-center">
          {!r.paused && <span title={`Next: ${when(r.nextAt)}`} className={cn("text-[12px] text-muted-foreground tabular-nums", !still && "group-hover:opacity-0 group-has-[:focus-visible]:opacity-0")}><span className="sr-only">Next </span>{soon(r.nextAt)}</span>}
          {!still && <span className="absolute right-0 flex bg-accent pl-1 opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100">
            {write && <><IconButton label={`Run ${r.name} now`} onClick={() => { if (!started) void run(() => window.api.runRoutine(mateId, r.id), () => setStarted(true)); }}>{started ? <Check size={14} /> : <Play size={14} />}</IconButton>
            <IconButton label={`Edit ${r.name}`} data-edit={r.id} disabled={!canEdit} onClick={onEdit}><Pencil size={14} /></IconButton></>}
            <span ref={remove} className="flex"><IconButton label={`Remove ${r.name}`} onClick={() => setAsking(true)}><Trash size={14} /></IconButton></span>
          </span>}
        </span>
        {still ? r.paused && <span className="text-[12px] text-muted-foreground">Paused</span> : <Switch on={!r.paused} onChange={(on) => void pause(!on)} label={`${r.paused ? "Resume" : "Pause"} ${r.name}`} />}
      </div>
      <span className="sr-only" aria-live="polite">{started && "Started"}</span>
      {error && <Problem className="px-2 pb-2">{error}</Problem>}
    </div>
  );
}

function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cn("relative block", className)}>
      <select {...props} className={cn(inputClass, "appearance-none truncate pr-7!")}>{children}</select>
      <ChevronDown size={12} aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-casuro-dark/55" />
    </span>
  );
}

function Form({ mateId, routine, id, onDone }: { mateId: string; routine?: Routine; id?: string; onDone: () => void }) {
  const was = routine?.schedule;
  const [name, setName] = useState(routine?.name ?? ""), [task, setTask] = useState(routine?.task ?? "");
  // "minutes", "day", "weekday" or a day's name, as a Schedule has it.
  const [how, setHow] = useState<string>(was?.every ?? "day");
  const [at, setAt] = useState(was && "at" in was ? was.at : "09:00");
  const [minutes, setMinutes] = useState(was && "minutes" in was ? String(was.minutes) : "60");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);

  // The whole of it in sight, Save included.
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => { void box.current?.scrollIntoView({ block: "nearest" }); }, []); // it may return a promise, which an effect must not

  const save = async () => {
    const n = Number(minutes);
    const problem = !name.trim() ? "Give the routine a name." : !task.trim() ? "Say what the routine should do."
      : how === "minutes" ? (!Number.isInteger(n) || n < 15 || n > 1440) && "Choose between 15 and 1440 minutes." : !at && "Choose a time.";
    if (problem) { setError(problem); return; }
    const schedule: Schedule = how === "minutes" ? { every: "minutes", minutes: n } : { every: how, at };
    setBusy(true); setError("");
    try {
      // `paused` is left out: it may have changed since the form was opened.
      await window.api.saveRoutine(mateId, { ...(id && { id }), name: name.trim(), task: task.trim(), schedule });
      onDone();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <form ref={box} noValidate aria-label={routine ? `Edit ${routine.name}` : "Add a routine"} className="scroll-my-3 space-y-1.5 px-2 py-1.5"
      onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey && !busy) { e.preventDefault(); void save(); } }}>
      <input autoFocus aria-label="Name" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" maxLength={80} />
      <textarea aria-label="What to do" className={cn(areaClass, edge, "block")} rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder="What to do" />
      <div className="flex flex-wrap items-center gap-1.5">
        <Select aria-label="When" className="min-w-0 flex-1 @md:max-w-44" value={how} onChange={(e) => setHow(e.target.value)}>
          <option value="day">Every day</option>
          <option value="weekday">Weekdays</option>
          {DAYS.map((d) => <option key={d} value={d}>Every {d[0].toUpperCase() + d.slice(1)}</option>)}
          <option value="minutes">Every so often</option>
        </Select>
        {how === "minutes"
          ? <><input type="number" aria-label="Minutes between" min={15} max={1440} step={1} className={cn(inputClass, "w-16! pr-1!")} value={minutes} onChange={(e) => setMinutes(e.target.value)} /><span className="text-muted-foreground">min</span></>
          : <><span className="text-muted-foreground">at</span><input type="time" aria-label="Time" className={cn(inputClass, "w-[84px]! [&::-webkit-calendar-picker-indicator]:hidden")} value={at} onChange={(e) => setAt(e.target.value)} /></>}
        <div className="flex w-full justify-end gap-1 @md:ml-auto @md:w-auto">
          <Button kind="plain" small disabled={busy} onClick={onDone}>Cancel</Button>
          <Button type="submit" small disabled={busy}>Save</Button>
        </div>
      </div>
      {error && <Problem>{error}</Problem>}
    </form>
  );
}
