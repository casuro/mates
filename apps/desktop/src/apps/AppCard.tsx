import { isEnded } from "../cloud";
import { cn } from "../lib";
import { useAppState } from "../panes";
import { APP_STATUS, Face, openApp } from "./AppsSection";

const WORDS = { ...APP_STATUS, ready: "Ready", failed: "Could not finish" };

/** An app a mate worked on, in its chat, as on the web (components/mates/app-chat-card.tsx): how it is doing now, and the way in. Nothing once it was deleted. */
export function AppCard({ id }: { id: string }) {
  const state = useAppState(), app = state.apps?.find((a) => a.id === id || a.cloud === id);
  if (!app) return null;
  const busy = app.status === "building", ended = isEnded(state) && app.where === "cloud", words = ended && (busy || app.status === "waiting") ? "" : app.doing || WORDS[app.status];
  return (
    <button type="button" title={`Open ${app.name}`} disabled={!app.mine && !app.url} onClick={() => openApp(app, "beside")} className="flex w-full max-w-[320px] items-center rounded-xl bg-tint/6 px-3 py-2.5 text-left transition-colors enabled:hover:bg-tint/9">
      <Face app={app} ended={ended} />
      <span className="ml-0.5 flex min-w-0 flex-1 flex-col">
        <span className="truncate leading-5 font-medium text-chat-foreground-strong">{app.name}</span>
        <span aria-live="polite" className={cn("truncate text-xs leading-4", app.status === "failed" ? "text-destructive" : "text-chat-foreground-faint")}>{words}</span>
      </span>
    </button>
  );
}
