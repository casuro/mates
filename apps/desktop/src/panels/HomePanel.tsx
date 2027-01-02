// Ported from Orca (MIT, see THIRD_PARTY_NOTICES.md): components/bots/{BotActivityPanel,BotPanelRow,BotNeedRow}.tsx and items/bot-item-row-hover-actions.ts.
import { useState, type ReactNode } from "react";
import { CalendarClock, Check, Ellipsis, Eraser, Hand, Loader, Monitor, Pause, Pencil, Play, Plus, Share, SquarePen, Trash } from "../icons";
import { Avatar, MarkedFace } from "../Avatar";
import { isOffline, useCan } from "../cloud";
import { EditFace } from "../EditFace";
import { Menu } from "../kit";
import { attempt, cn, elapsed, firstLine, soon, useLastWords, useNow, useRoutines, when } from "../lib";
import { titleOf } from "../NeedsCard";
import { ask, open, showPanel, useAppState, useMate } from "../panes";
import { shareMate } from "../ShareMate";
import type { Mate, Need, Routine } from "../types";
import { useEnded, useStill } from "./ended";
import { openNotes } from "./NotesDialog";
import { canWrite, openRoutine } from "./RoutinesPanel";

const small = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-expanded:bg-accent aria-expanded:text-accent-foreground dark:hover:bg-accent/50";

export default function HomePanel({ mateId }: { mateId: string; covered?: boolean }) {
  const mate = useMate(mateId), state = useAppState(), { needs } = state, can = useCan(mateId), last = useLastWords([mateId])[mateId], routines = useRoutines([mateId])[mateId], still = useStill(mate?.home);
  useNow(1000, mate?.status === "working");
  useNow(30_000);
  if (!mate) return null;
  const offline = isOffline(mate, state), asks = offline ? [] : needs.filter((n) => n.mateId === mateId), said = offline ? "Offline" : last ? firstLine(last.routine ?? last.text) : "";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto py-3 pr-2 pl-3.5">
      <header className="flex items-center gap-2.5 px-2 pt-1 pb-1">
        <EditFace mateId={mateId}>{offline ? <MarkedFace mate={mate} size={36} offline /> : <Avatar face={mate.face} avatar={mate.avatar} size={36} status={mate.status === "waiting" ? "waiting" : undefined} />}</EditFace>
        <div className="min-w-0 flex-1">
          <h2 title={mate.name} className="truncate text-sm leading-5 font-semibold">{mate.name}</h2>
          {said && <p title={said} className="truncate text-xs text-muted-foreground">{said}</p>}
        </div>
        {!still && <div className="flex shrink-0 items-center gap-1">
          <button type="button" aria-label={`Edit ${mate.name}`} title="Edit" onClick={() => ask({ what: "edit", mateId })} className={small}><Pencil size={14} /></button>
          <Menu label="More" align="right" covering={false} className={small} trigger={<Ellipsis size={14} />} items={[
            ...(mate.problem ? [] : [{ label: "Share", icon: <Share size={14} />, onPick: () => void shareMate(mateId) }]),
            ...(can.notes ? [{ label: "Notes", icon: <SquarePen size={14} />, onPick: () => openNotes(mateId) }] : []),
            ...(can.clearChat ? [{ label: "Clear the chat", icon: <Eraser size={14} />, onPick: () => ask({ what: "clear", mateId }) }] : []),
            ...(!mate.problem || can.notes || can.clearChat ? ["line" as const] : []),
            { label: `Remove ${mate.name}`, icon: <Trash size={14} />, danger: true, onPick: () => ask({ what: "remove", mateId }) },
          ]} />
        </div>}
      </header>

      {asks.length > 0 && <Part title="Needs you">{asks.map((n) => <NeedRow key={n.id} need={n} mate={mate} />)}</Part>}
      {mate.status === "working" && !offline && (
        <Part title="Now">
          <Row icon={<Loader size={14} className="animate-spin text-agent-working" />} title={mate.doing || "Working"} end={mate.since ? elapsed(Date.now() - mate.since) : undefined} />
        </Part>
      )}
      {routines && (
        <Part title="Routines" action={can.writeRoutines && !still && <button type="button" aria-label="Add a routine" title="Add a routine" onClick={() => openRoutine(mateId, "new")} className={small}><Plus size={14} /></button>}>
          {routines.length ? routines.map((r) => <RoutineRow key={r.id} mateId={mateId} home={r.home ?? mate.home} routine={r} />) : <p className="px-2 py-1 text-[13px] leading-5 text-muted-foreground">No routines</p>}
        </Part>
      )}
    </div>
  );
}

const Part = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section aria-label={title} className="group/part flex flex-col gap-0.5">
    <div className="flex h-7 items-center gap-1 px-2">
      <h3 className="min-w-0 flex-1 truncate text-xs font-semibold text-muted-foreground dark:text-muted-foreground/80">{title}</h3>
      {action && <span className="flex opacity-0 group-focus-within/part:opacity-100 group-hover/part:opacity-100">{action}</span>}
    </div>
    {children}
  </section>
);

/** One line: what it is, its name, and at the end a time, over which its actions lie while it is pointed at. */
function Row({ icon, title, label, detail, end, endTitle, dimmed, onOpen, actions }: { icon: ReactNode; title: string; label?: string; detail?: string; end?: string; endTitle?: string; dimmed?: boolean; onOpen?: () => void; actions?: ReactNode }) {
  const words = <><span className="block truncate text-[13px] leading-5">{title}</span>{detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}</>;
  return (
    <div className={cn("group/item relative flex min-w-0 items-start gap-2 rounded-sm px-2 py-1", onOpen && "hover:bg-accent has-[:focus-visible]:bg-accent has-[>button:focus-visible]:ring-1 has-[>button:focus-visible]:ring-ring has-[>button:focus-visible]:ring-inset")}>
      <span className={cn("flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground", dimmed && "opacity-60")}>{icon}</span>
      {onOpen
        ? <button type="button" title={title} aria-label={label} onClick={onOpen} className={cn("plain-focus min-w-0 flex-1 text-left", dimmed && "text-muted-foreground")}>{words}</button>
        : <div title={title} className="min-w-0 flex-1">{words}</div>}
      {end && <span title={endTitle} className={cn("shrink-0 text-xs leading-5 whitespace-nowrap text-muted-foreground tabular-nums", !!actions && "group-hover/item:invisible group-has-[:focus-visible]/item:invisible")}>{end}</span>}
      {actions && <span className="pointer-events-none absolute top-0.5 right-1 flex items-center gap-0.5 bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px] opacity-0 group-hover/item:pointer-events-auto group-hover/item:opacity-100 group-has-[:focus-visible]/item:pointer-events-auto group-has-[:focus-visible]/item:opacity-100">{actions}</span>}
    </div>
  );
}
const inRow = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-tint/10 hover:text-foreground";

/** Opens where it is answered: the live page when the mate needs a hand there, else its card in the chat. */
function NeedRow({ need, mate }: { need: Need; mate: Mate }) {
  const { title } = titleOf(need), page = need.kind === "takeover";
  const answer = () => {
    open({ mateId: mate.id });
    requestAnimationFrame(() => {
      const card = [...document.querySelectorAll<HTMLElement>("main section[aria-label]")].find((s) => s.getAttribute("aria-label") === `${mate.name}: ${title}`);
      card?.scrollIntoView({ block: "nearest" });
      card?.querySelector<HTMLElement>("input, textarea, [data-answers] button")?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    });
  };
  return <Row icon={page ? <Monitor size={14} className="text-casuro-orange" /> : <Hand size={14} className="text-casuro-orange" />} title={title} detail={need.site} onOpen={page ? () => showPanel("computer", mate.id) : answer} />;
}

function RoutineRow({ mateId, home, routine: r }: { mateId: string; home: Mate["home"]; routine: Routine }) {
  const [started, setStarted] = useState(false), still = useEnded() && home === "cloud", write = canWrite(r, useCan(mateId).writeRoutines) && !still;
  const run = async () => { if (!started && await attempt(window.api.runRoutine(mateId, r.id))) { setStarted(true); setTimeout(() => setStarted(false), 2500); } };
  const pause = () => void attempt(window.api.saveRoutine(mateId, { id: r.id, name: r.name, task: r.task, schedule: r.schedule, paused: !r.paused }));
  return (
    <Row icon={r.paused ? <Pause size={14} /> : <CalendarClock size={14} />} title={r.name} label={write ? `Edit ${r.name}` : undefined} dimmed={r.paused} onOpen={write ? () => openRoutine(mateId, r.id) : undefined}
      end={r.paused ? "Paused" : soon(r.nextAt)} endTitle={r.paused ? r.said : `${r.said}. Next: ${when(r.nextAt)}`}
      actions={still ? undefined : r.paused ? <button type="button" aria-label={`Resume ${r.name}`} title="Resume" onClick={pause} className={inRow}><Play size={14} /></button> : <>
        {write && <button type="button" aria-label={`Run ${r.name} now`} title="Run now" onClick={() => void run()} className={inRow}>{started ? <Check size={14} /> : <Play size={14} />}</button>}
        <button type="button" aria-label={`Pause ${r.name}`} title="Pause" onClick={pause} className={inRow}><Pause size={14} /></button>
      </>} />
  );
}
