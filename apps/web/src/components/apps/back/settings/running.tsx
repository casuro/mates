"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { PauseCircle, PlayCircle } from "@phosphor-icons/react/ssr";
import { api } from "../../../../../convex/_generated/api";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { PANEL } from "@/components/brand/corners";

// Whether the app is open to visitors, and the one switch that closes it
// for a while. A draft has nothing to pause until it is published.

export function Running({ app }: { app: AppRecord }) {
  const appId = asAppId(app._id);
  const pause = useMutation(api.microApps.apps.pause);
  const resume = useMutation(api.microApps.apps.resume);
  const [switching, setSwitching] = useState(false);
  const paused = app.status === "paused";
  const live = app.status === "live";

  const toggle = async () => {
    setSwitching(true);
    try {
      if (paused) await resume({ appId });
      else await pause({ appId });
    } catch (e) {
      toast.error(errorMessage(e, "Could not change it."));
    } finally {
      setSwitching(false);
    }
  };

  const Icon = paused ? PauseCircle : PlayCircle;
  return (
    <section className={cn(PANEL, "flex items-center gap-3 border border-casuro-dark/10 bg-background px-4 py-3")}>
      <Icon
        weight="regular"
        className={cn("size-5 shrink-0", paused ? "text-casuro-yellow" : live ? "text-casuro-green" : "text-casuro-dark/35")}
      />
      <div className="min-w-0 flex-1">
        <p className="text-[14px] leading-5 font-medium text-casuro-dark">{paused ? "Paused" : "Running"}</p>
        <p className="text-[12px] leading-[18px] text-casuro-dark/55">
          {paused ? "Visitors see a page saying the app is paused." : "Pausing closes it to visitors until you resume. Nothing is lost."}
        </p>
      </div>
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={switching || app.status === "draft" || app.status === "deleted"}
        title={app.status === "draft" ? "Publish the app first" : undefined}
        className="h-8 shrink-0 cursor-pointer rounded-full border border-casuro-dark/10 bg-background px-3.5 text-[13px] font-medium text-casuro-dark transition-colors hover:bg-casuro-muted disabled:cursor-default disabled:opacity-50 disabled:hover:bg-background"
      >
        {switching ? "…" : paused ? "Resume" : "Pause"}
      </button>
    </section>
  );
}
