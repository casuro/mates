import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Ellipsis } from "../icons";
import { Button, Menu, type MenuItem } from "../kit";
import { attempt, errorText } from "../lib";
import type { Paged } from "../types";
import { Loading, Trouble } from "./kit";

// What the admin pages share.

/** What can be done with a row. */
export const RowMenu = ({ label, items }: { label: string; items: MenuItem[] }) => <Menu label={label} align="right" trigger={<Ellipsis size={16} />} items={items} />;

/** One of a few in a filter, with "all of them" first. */
export const all = <T extends { id: string; label: string }>(label: string, options: T[]) => [{ id: "", label }, ...options];

/** Empty pages in a row that are read on their own: a rare filter may find nothing for a long while. */
const EMPTY_PAGES = 5;

/** A long list, read a page at a time. `key` names what is asked for: another one starts from the top. */
export function usePaged<T extends { id: string }>(key: string, read: (cursor?: string) => Promise<Paged<T>>) {
  const [list, setList] = useState<{ rows: T[]; cursor: string | null; error?: string } | null>(null), [busy, setBusy] = useState(true);
  const turn = useRef(0), reader = useRef(read);
  reader.current = read;
  const load = useCallback(async (before: T[], cursor?: string) => {
    const mine = ++turn.current;
    let at = cursor;
    setBusy(true);
    try {
      for (let i = 1; ; i++) {
        const page = await reader.current(at);
        if (mine !== turn.current) return;
        if (page.rows.length || page.cursor === null || i === EMPTY_PAGES) {
          const had = new Set(before.map((r) => r.id)); // a row that came in meanwhile pushes others onto the next page
          setList({ rows: [...before, ...page.rows.filter((r) => !had.has(r.id))], cursor: page.cursor });
          break;
        }
        at = page.cursor;
      }
    } catch (e) {
      if (mine !== turn.current) return;
      setList({ rows: before, cursor: at ?? null, error: errorText(e) });
    }
    setBusy(false);
  }, []);
  useEffect(() => { setList(null); void load([]); return () => { turn.current++; }; }, [key, load]);
  return { list, busy, more: () => void load(list?.rows ?? [], list?.cursor ?? undefined) };
}

/** Under a long list: what went wrong, or the button for the rest of it. */
export function Rest({ of: { list, busy, more } }: { of: ReturnType<typeof usePaged> }) {
  if (!list) return <Loading />;
  if (list.error !== undefined) return <Trouble words={list.error} onRetry={more} />;
  return list.cursor === null ? null : <div className="flex justify-center py-2"><Button kind="plain" small disabled={busy} onClick={more}>{busy ? "Loading" : "Show more"}</Button></div>;
}

/** Something read once, and again when `key` changes. What was there stays until the new one is. */
export function useOnce<T>(key: string, read: () => Promise<T>) {
  const [now, setNow] = useState<{ key: string; value?: T; error?: string } | null>(null), [again, setAgain] = useState(0), reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let gone = false;
    reader.current().then((value) => { if (!gone) setNow({ key, value }); }, (e: unknown) => { if (!gone) setNow({ key, error: errorText(e) }); });
    return () => { gone = true; };
  }, [key, again]);
  return { value: now?.value, error: now?.error, late: now?.key !== key, retry: () => { setNow(null); setAgain((n) => n + 1); }, refresh: () => setAgain((n) => n + 1) };
}

/** Runs one thing at a time, and says so if it fails. */
export function useBusy() {
  const [busy, setBusy] = useState(false), on = useRef(false);
  const run = async (work: () => Promise<unknown>) => {
    if (on.current) return false;
    on.current = true; setBusy(true);
    try { return await attempt(work()); } finally { on.current = false; setBusy(false); }
  };
  return [busy, run] as const;
}

/** What went wrong inside a dialog, where the line at the foot of the window cannot be seen. */
export const Wrong = ({ children }: { children: ReactNode }) => <p role="alert" data-selectable className="mt-2 text-xs whitespace-pre-line text-destructive">{children}</p>;

/** The buttons at the foot of a dialog. */
export const Foot = ({ children }: { children: ReactNode }) => <div className="mt-4 flex justify-end gap-1">{children}</div>;
