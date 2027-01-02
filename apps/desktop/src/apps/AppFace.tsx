import { CircleAlert } from "../icons";
import { attempt, cn } from "../lib";
import { open, type Where } from "../panes";
import type { AppRow } from "../types";
import { AppCover } from "./AppCover";

export const APP_STATUS: Record<AppRow["status"], string> = { building: "Building", waiting: "Waiting for you", ready: "Not published", live: "Live", paused: "Paused", failed: "Failed" };

/** Someone else's is only used: it opens where it lives. */
export function openApp({ id, mine, url }: AppRow, where?: Where) { if (mine) open({ appId: id }, where); else if (url) void attempt(window.api.openLink(url)); }

/** The picture, with its mark in a gap cut from it, so whatever is behind the row shows through. */
export function Face({ app, ended }: { app: AppRow; ended: boolean }) {
  const working = app.status === "building", marked = app.mine && !(ended && app.status !== "failed") && (working || app.status === "waiting" || app.status === "failed"), gap = app.status === "waiting" ? 6 : 8;
  return (
    <span className="relative mr-2 shrink-0">
      <span className="flex" style={marked ? { maskImage: `radial-gradient(circle at calc(100% - 1px) calc(100% - 1px), transparent ${gap}px, #000 ${gap + 0.5}px)` } : undefined}><AppCover app={app} size={32} /></span>
      {marked && (
        <span aria-hidden className="absolute right-px bottom-px flex size-0 items-center justify-center">
          {app.status === "failed" ? <CircleAlert size={12} className="shrink-0 text-destructive" />
            : <span className={cn("shrink-0 rounded-full", working ? "size-3 animate-spin border-2 border-(--going)/25 dark:border-(--going)/30 border-t-(--going)! motion-reduce:border-(--going)" : "size-2 bg-casuro-orange")} />}
        </span>
      )}
    </span>
  );
}
