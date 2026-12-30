"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { format } from "date-fns";
import { CircleNotch, Play } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ROW_ACTION } from "@/components/apps/back/publish/version-list";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord, AppRelease } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { SLAB } from "@/components/brand/corners";

// The app's jobs (convex/microApps/jobs.ts): each job route the published
// version declares, with when it runs next and a Run now, then the recent
// runs, drawn as the Versions table is. The tab shows only for an app that
// has jobs (hasJobs).

type Run = {
  _id: string;
  path: string;
  space: "live" | "preview";
  state: "queued" | "running" | "succeeded" | "failed";
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  dueAt: number;
  createdAt: number;
  finishedAt: number | null;
};

/** Whether an app has any jobs, in its published version or its latest saved one. */
export function hasJobs(app: AppRecord, releases: AppRelease[]): boolean {
  const live = releases.find((r) => r._id === app.liveReleaseId);
  return (app.jobs?.length ?? 0) > 0 || (live?.jobs?.length ?? 0) > 0;
}

const when = (at: number) => format(at, "d MMM, HH:mm");

function RunState({ run }: { run: Run }) {
  if (run.state === "succeeded") {
    return <span className="font-mono text-[11px] leading-none text-casuro-green">Done</span>;
  }
  if (run.state === "failed") return <span className="text-[12px] text-destructive">Failed</span>;
  if (run.state === "running") {
    return (
      <span className="flex items-center gap-1 text-[12px] text-casuro-dark">
        <CircleNotch className="size-3 animate-spin" />
        Running
      </span>
    );
  }
  return <span className="text-[12px] text-casuro-dark/55">{run.attempts > 0 ? "Trying again" : "Waiting"}</span>;
}

export function JobsPanel({ app }: { app: AppRecord }) {
  const appId = asAppId(app._id);
  const view = useQuery(api.microApps.jobs.forApp, { appId });
  const runNow = useMutation(api.microApps.jobs.runNow);
  const [starting, setStarting] = useState<string | null>(null);

  if (view === undefined) return <Skeleton className={cn(SLAB, "h-28 w-full")} />;
  if (view === null) return null;

  const start = async (path: string) => {
    setStarting(path);
    try {
      await runNow({ appId, path });
    } catch (e) {
      toast.error(errorMessage(e, "Could not start it."));
    } finally {
      setStarting(null);
    }
  };

  return (
    <div className="space-y-6">
      {view.jobs.length === 0 ? (
        // What has not been published yet is named just below.
        view.unpublished.length > 0 ? null : <p className="text-[13px] text-casuro-dark/55">Publish to run its background tasks.</p>
      ) : (
        <ol className={cn(SLAB, "bg-casuro-muted px-2 py-1 text-[13px]")}>
          {view.jobs.map((job) => (
            <li key={job.path} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-[13px] text-casuro-dark">{job.path}</div>
                <div className="mt-1 font-mono text-[11px] text-casuro-dark/75">
                  {job.every ? `Every ${job.every}` : "When the app asks"}
                  {job.nextRunAt ? ` · next ${when(job.nextRunAt)}` : ""}
                </div>
              </div>
              <Button
                variant="ghost"
                className={ROW_ACTION}
                disabled={!view.canRun || starting !== null}
                onClick={() => void start(job.path)}
              >
                {starting === job.path ? <CircleNotch className="animate-spin" /> : <Play />}
                Run now
              </Button>
            </li>
          ))}
        </ol>
      )}
      {view.unpublished.length > 0 && (
        <p className={view.jobs.length > 0 ? "-mt-3 text-[12px] text-casuro-dark/55" : "text-[13px] text-casuro-dark/55"}>
          Runs once published: <span className="font-mono">{view.unpublished.join(", ")}</span>
        </p>
      )}

      {view.runs.length > 0 && (
        <ol className={cn(SLAB, "bg-casuro-muted px-2 py-1 text-[13px]")}>
          {view.runs.map((run: Run) => (
            <li key={run._id} className="px-3 py-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 truncate font-mono text-[13px] text-casuro-dark">{run.path}</span>
                <RunState run={run} />
              </div>
              <div className="mt-1 font-mono text-[11px] text-casuro-dark/75">
                <time dateTime={new Date(run.createdAt).toISOString()} title={new Date(run.createdAt).toLocaleString()}>
                  {when(run.finishedAt ?? run.createdAt)}
                </time>
                {` · try ${Math.max(run.attempts, 1)} of ${run.maxAttempts}`}
                {run.space === "preview" ? " · preview" : ""}
                {run.state === "queued" && run.attempts > 0 ? ` · next ${when(run.dueAt)}` : ""}
              </div>
              {run.lastError && run.state !== "succeeded" && (
                <p className={run.state === "failed" ? "mt-1 text-[12px] break-words text-destructive" : "mt-1 text-[12px] break-words text-casuro-dark/55"}>
                  {run.lastError}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
