"use client";

import { useEffect, useMemo, useRef } from "react";
import { JetBrains_Mono } from "next/font/google";
import { useQuery } from "convex/react";
import { api } from "../../../../../convex/_generated/api";
import type { ReleaseId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { logLines, logTime } from "./release-log-lines";

// What one version printed while it was built and put live
// (convex/microApps/releases.ts logs), drawn as a terminal prints it: the
// mono face, a line a line, each led by the time it was printed. It fills in
// while the version is on its way and stays with the version afterwards.

// A terminal's face, for the log alone: the app's own mono is not a font
// made for reading output.
const terminal = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"] });

/** The reader's zone as its short name (PST, CET), for the column's heading. */
function zoneName(): string {
  try {
    const part = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
    return part?.value ?? "";
  } catch {
    return "";
  }
}

export function ReleaseLog({ releaseId, running }: { releaseId: string; running: boolean }) {
  const log = useQuery(api.microApps.releases.logs, { releaseId: releaseId as ReleaseId });
  const box = useRef<HTMLDivElement>(null);
  // Follows the newest line while the version is on its way, unless the
  // reader has scrolled up to read something.
  const following = useRef(true);
  const text = log?.text ?? "";
  const lines = useMemo(() => logLines(text), [text]);
  const zone = useMemo(() => zoneName(), []);
  useEffect(() => {
    const node = box.current;
    if (node && running && following.current) node.scrollTop = node.scrollHeight;
  }, [lines.length, running]);

  if (log === undefined) return <p className="px-3 pb-2 text-[12px] text-casuro-dark/45">Loading the log…</p>;
  if (lines.length === 0) {
    return (
      <p className="px-3 pb-2 text-[12px] text-casuro-dark/45">
        {running ? "Waiting for the first lines…" : "No log was kept for this version."}
      </p>
    );
  }
  return (
    // As a terminal prints it, on the page's own white: the mono face, a
    // line a line, each led by the time it was printed.
    <div
      ref={box}
      onScroll={(e) => {
        const node = e.currentTarget;
        following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
      }}
      title={zone ? `Times are in ${zone}` : undefined}
      className={cn(
        terminal.className,
        "mx-3 mb-2 max-h-[26rem] overflow-auto bg-background px-4 py-3 text-[12.5px] leading-[1.7] text-casuro-dark",
      )}
    >
      {lines.map((line, i) => (
        <div key={i} className="flex gap-3">
          <span className="shrink-0 whitespace-pre text-casuro-dark/40 tabular-nums select-none">
            {line.at ? logTime(line.at) : "                   "}
          </span>
          <span
            className={cn(
              "min-w-0 break-words whitespace-pre-wrap",
              line.failed ? "text-destructive" : line.step ? "font-medium text-casuro-blue" : undefined,
            )}
          >
            {line.step ? `$ ${line.text}` : line.text || "\u00a0"}
          </span>
        </div>
      ))}
    </div>
  );
}
