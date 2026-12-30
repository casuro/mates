// Its rows are ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): activity/inbox/ActivityInboxRow.tsx.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppCover } from "./apps";
import { Avatar } from "./Avatar";
import { isEnded, waitingApps } from "./cloud";
import { CalendarClock, CircleAlert, Phone, type Icon } from "./icons";
import { Button } from "./kit";
import { clock, cn, errorText, firstLine, isToday } from "./lib";
import { NeedCard, settle } from "./NeedsCard";
import { open, showPanel, useAppState } from "./panes";
import type { ActivityRow } from "./types";

type Read = { rows: ActivityRow[]; cursor: string | null };

/** What was done, read page by page. News puts the first page on top of what was read. */
function useActivity() {
  const [read, setRead] = useState<Read | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), turn = useRef(0);
  const first = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const page = await window.api.activity.get();
      if (mine !== turn.current) return;
      setError(null);
      setRead((was) => {
        const last = page.rows.at(-1), ids = new Set(page.rows.map((r) => r.id)), older = was && last && page.cursor ? was.rows.filter((r) => !ids.has(r.id) && r.at <= last.at) : [];
        return older.length ? { rows: [...page.rows, ...older], cursor: was!.cursor } : page;
      });
    } catch (e) { if (mine === turn.current) setError(errorText(e)); }
  }, []);
  useEffect(() => { void first(); const off = window.api.activity.onActivity(() => void first()); return () => { turn.current++; off(); }; }, [first]);
  const more = async () => {
    if (!read?.cursor || busy) return;
    setBusy(true);
    try {
      const page = await window.api.activity.get(read.cursor);
      setError(null);
      setRead((now) => { const ids = new Set(now?.rows.map((r) => r.id)); return { rows: [...(now?.rows ?? []), ...page.rows.filter((r) => !ids.has(r.id))], cursor: page.cursor }; });
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  return { read, error, busy, more, first };
}

const dayName = (at: number) => {
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  return isToday(at) ? "Today" : new Date(at).toDateString() === yesterday.toDateString() ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
};
const KINDS: Partial<Record<ActivityRow["kind"], { icon: Icon; name: string }>> = { routine: { icon: CalendarClock, name: "Routine" }, call: { icon: Phone, name: "Call" }, error: { icon: CircleAlert, name: "Failed" } };

/** What waits for the person, answered here, and under it what was done. */
export function Activity() {
  const state = useAppState(), { needs, mates, apps } = state, ended = isEnded(state), asking = waitingApps(state), { read, error, busy, more, first } = useActivity();
  const waiting = needs.flatMap((need) => { const mate = mates.find((m) => m.id === need.mateId); return mate ? [{ need, mate }] : []; });
  const ids = waiting.map((x) => x.need.id).join();
  useLayoutEffect(settle, [ids]); // a press meant for the one that just went does not answer the next
  const days: { name: string; rows: ReactNode[] }[] = [];
  for (const row of read?.rows ?? []) {
    const mate = mates.find((m) => m.id === row.mateId), app = apps?.find((a) => a.id === row.appId);
    if (!mate && !app) continue; // it was removed since
    const name = dayName(row.at), who = mate?.name ?? app!.name;
    if (days.at(-1)?.name !== name) days.push({ name, rows: [] });
    days.at(-1)!.rows.push(<Row key={row.id} row={row} who={who} onOpen={() => open(mate ? { mateId: mate.id } : { appId: app!.id })}
      picture={mate ? <Avatar face={mate.face} avatar={mate.avatar} size={28} /> : <AppCover app={app!} size={28} />} />);
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-6 [scrollbar-gutter:stable_both-edges]">
      <div className="mx-auto flex max-w-[640px] flex-col gap-5">
        {waiting.length + asking.length > 0 && (
          <Part title="Waiting for you"><div className="space-y-2">
            {waiting.map(({ need, mate }) => <NeedCard key={need.id} need={need} mate={mate} onMate={() => open({ mateId: mate.id })} onBrowser={() => showPanel("computer", mate.id)} />)}
          </div>
          {asking.length > 0 && <ul className={cn("-mx-2", waiting.length > 0 && "mt-2")}>{asking.map((a) => <Row key={a.id} row={{ id: a.id, at: a.updatedAt, appId: a.id, kind: "app", title: a.name }} who="App" onOpen={() => open({ appId: a.id })} picture={<AppCover app={a} size={28} />} />)}</ul>}
          </Part>
        )}
        {days.map((d) => <Part key={d.name} title={d.name}><ul className="-mx-2">{d.rows}</ul></Part>)}
        {error ? !ended && <p role="alert" className="flex items-center gap-2 text-muted-foreground"><span className="min-w-0 flex-1">{error}</span><Button kind="quiet" small onClick={() => void (read ? more() : first())}>Try again</Button></p>
          : read?.cursor && <Button kind="quiet" disabled={busy} onClick={() => void more()} className="self-center">Show more</Button>}
      </div>
      {(read ? !error && !read.cursor : error && ended) && !days.length && !waiting.length && !asking.length && <p className="pt-[30vh] text-center text-muted-foreground">Nothing yet</p>}
    </div>
  );
}

export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title}><h2 className="mb-1 flex h-7 items-center text-xs font-semibold text-muted-foreground">{title}</h2>{children}</section>
);

export function Row({ row, who, picture, onOpen }: { row: ActivityRow; who: string; picture: ReactNode; onOpen: () => void }) {
  const kind = KINDS[row.kind], text = row.text ? firstLine(row.text) : "", bad = row.kind === "error";
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-tint/5 focus-visible:ring-2 focus-visible:ring-ring/50">
        {picture}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="min-w-0 truncate font-medium">{firstLine(row.title) || who}</span>
            {kind && <span role="img" aria-label={kind.name} title={kind.name} className={cn("shrink-0", bad ? "text-destructive" : "text-muted-foreground")}><kind.icon size={12} /></span>}
            <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{clock(row.at)}</span>
          </span>
          <span className="flex min-w-0 gap-1.5 text-xs leading-4 text-muted-foreground">
            <span className="max-w-[40%] shrink-0 truncate">{who}</span>{text && <><span aria-hidden>·</span><span className={cn("min-w-0 truncate", bad && "text-destructive")}>{text}</span></>}
          </span>
        </span>
      </button>
    </li>
  );
}
