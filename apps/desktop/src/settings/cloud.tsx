import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Picture } from "../Avatar";
import { isEnded } from "../cloud";
import { errorText } from "../lib";
import { useAppState } from "../panes";
import type { Person, SettingsApi, SettingsNews, SettingsPageId, SettingsPages } from "../types";
import { SignInHere, useEnded } from "../panels/ended";
import { Loading, Page, Section, Trouble } from "./kit";
import { PAGES, titleOf } from "./pages";

// What the pages of Mates Cloud share: following a page's data, and drawing it while it is not there yet.

type Heard<P extends SettingsPageId> = { value?: SettingsPages[P]; error?: string };

/** The data of a page, followed while the page is drawn. After an action it comes anew by itself. */
export function useCloud<P extends SettingsPageId>(id: P): Heard<P> & { api: SettingsApi; retry: () => void } {
  const state = useAppState(), { cloud } = state, ended = isEnded(state), api = window.api.settings!, home = cloud.account?.workspaceId;
  const [now, setNow] = useState<Heard<P>>({}), [again, setAgain] = useState(0), had = useRef("");
  useEffect(() => {
    if (ended && had.current === `${home}/${id}`) return; // as last read, until the sign-in is back
    let gone = false, heard = false;
    if (had.current !== `${home}/${id}`) setNow({});
    const off = api.onSettings((news: SettingsNews) => {
      if (gone || news.page !== id) return;
      heard = true;
      had.current = news.error === undefined ? `${home}/${id}` : "";
      setNow(news.error === undefined ? { value: news.value as SettingsPages[P] } : { error: news.error });
    });
    api.get(id).then((value) => { if (!gone && !heard) { had.current = `${home}/${id}`; setNow({ value }); } }, (e: unknown) => { if (!gone && !heard) { had.current = ""; setNow({ error: errorText(e) }); } });
    return () => { gone = true; off(); void api.close(id).catch(() => {}); };
  }, [api, id, home, again, ended]);
  return { ...now, api, retry: useCallback(() => setAgain((n) => n + 1), []) };
}

/** A page of Mates Cloud under its own name. `children` and `action` are drawn once its data is there. */
export function CloudPage<P extends SettingsPageId>({ id, action, children }: {
  id: P; action?: (value: SettingsPages[P], api: SettingsApi) => ReactNode; children: (value: SettingsPages[P], api: SettingsApi) => ReactNode;
}) {
  const { value, error, api, retry } = useCloud(id), ended = useEnded(), title = titleOf(PAGES.find((p) => p.id === id)!, useAppState().cloud.server?.own);
  return (
    <Page title={title} action={value && !ended && action?.(value, api)}>
      {ended && (error !== undefined || !value) ? <Section><SignInHere className="py-6" /></Section> : error !== undefined ? <Section><Trouble words={error} onRetry={retry} /></Section> : value ? <fieldset disabled={ended} className="flex min-w-0 flex-col gap-7 disabled:[&_[aria-haspopup]]:opacity-50 disabled:[&_[role=switch]]:opacity-50">{children(value, api)}</fieldset> : <Section><Loading rows={4} /></Section>}
    </Page>
  );
}

/** A number of credits, written as the web writes it (apps/web/convex/billing/creditUnit.ts, formatCredits). */
export const credits = (n: number) => (n > 0 && n < 1 ? "<1" : Math.round(n).toLocaleString("en-US"));
/** "Dec 24", and with the year where it is not this one. */
export const date = (at: number) => { const d = new Date(at); return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }); };

/** Someone's picture, or their first letter. */
export function PersonPicture({ person, size = 24 }: { person: Pick<Person, "name" | "picture">; size?: number }) {
  return <Picture of={person} size={size} />;
}
