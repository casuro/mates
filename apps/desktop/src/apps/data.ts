import { useEffect, useSyncExternalStore } from "react";
import { useScene } from "../first/scene";
import { complain } from "../lib";
import { useStill } from "../panels/ended";
import { useAppState } from "../panes";
import type { AppRow, AppView, Page } from "../types";

// What the window has been told of each app beside its row: what its tab shows, its preview's page, its picture.

const views = new Map<string, AppView>(), pages = new Map<string, Page>(), covers = new Map<string, string | null>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
let listening = false;
const subscribe = (l: () => void) => {
  if (!listening) {
    listening = true;
    window.api.apps.onApp((id, view) => { views.set(id, view); tell(); });
    window.api.apps.preview.onPage((id, page) => { pages.set(id, page); tell(); });
  }
  listeners.add(l);
  return () => { listeners.delete(l); };
};

export const openedApp = (id: string) => views.get(id);
export const useAppRow = (id: string): AppRow | undefined => useAppState().apps?.find((a) => a.id === id);
/** Opens it, and follows it while anything shows it. undefined: not read yet. */
export function useAppView(id: string): AppView | undefined {
  const view = useSyncExternalStore(subscribe, () => views.get(id)), { link } = useAppState().cloud, app = useAppRow(id), there = !!app, ended = useStill(app?.where), scene = useScene(), still = !!scene;
  useEffect(() => { if (!still && there && !(ended && views.has(id))) window.api.apps.get(id).then((v) => { views.set(id, v); tell(); }, ended ? () => {} : complain); }, [id, there, link, ended, still]);
  return scene ? scene.appView : view;
}
export const usePreviewPage = (id: string) => useSyncExternalStore(subscribe, () => pages.get(id));

/** The picture of its first page: read once for each name it has had. */
export function useCoverPicture({ id, cover }: Pick<AppRow, "id" | "cover">): string | null {
  const key = cover && `${id}:${cover}`, picture = useSyncExternalStore(subscribe, () => (key ? covers.get(key) : null));
  useEffect(() => {
    if (!key || covers.has(key)) return;
    covers.set(key, null); // asked for: nobody asks again
    window.api.apps.cover(id).then((p) => { covers.set(key, p); tell(); }, () => { covers.delete(key); });
  }, [id, key]);
  return picture ?? null;
}
