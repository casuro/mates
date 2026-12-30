import { ArrowUpRight, Cloud, Pause, Pencil, Play, Settings, Trash } from "../icons";
import type { MenuItem } from "../kit";
import { attempt } from "../lib";
import type { AppRow, AppView } from "../types";
import { askApp, publish } from "./ask";

/** What can be done with an app. `view` where it is open, which knows whether there is something to publish. */
export function appMenu(app: AppRow, view: AppView | undefined, /** Only looked at, until the sign-in is back. */ ended: boolean): MenuItem[] {
  const { apps, openLink } = window.api, { url } = app;
  // A failed or busy one may be live to its people all the same: its address says so.
  const live = url !== null && app.status !== "paused";
  const use: MenuItem[] = live ? [{ label: "Open app", icon: <ArrowUpRight size={16} />, onPick: () => void attempt(openLink(url)) }] : [];
  if (ended) return use;
  return [
    ...(view?.canPublish ? [{ label: view.version ? "Update" : "Publish", icon: <Cloud size={16} />, onPick: () => void publish(app.id) }] : []),
    ...use,
    { label: "Rename", icon: <Pencil size={16} />, onPick: () => askApp({ what: "rename", appId: app.id }) },
    ...(app.status === "paused" ? [{ label: "Resume", icon: <Play size={16} />, onPick: () => void attempt(apps.resume(app.id)) }] : live ? [{ label: "Pause", icon: <Pause size={16} />, onPick: () => void attempt(apps.pause(app.id)) }] : []),
    "line",
    { label: "Settings", icon: <Settings size={16} />, onPick: () => askApp({ what: "settings", appId: app.id }) },
    "line",
    { label: "Delete", icon: <Trash size={16} />, danger: true, onPick: () => askApp({ what: "delete", appId: app.id }) },
  ];
}
