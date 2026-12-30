"use client";

import type { ReactNode } from "react";
import type { Doc } from "../../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { MatePhone } from "./mate-phone";
import { MateRoutines } from "./mate-routines";
import { MateScreen } from "./mate-screen";
import type { WorkspaceTab } from "./workspace-tabs";

// The panel beside a mate's chat: its computer, its phone or its routines,
// one at a time. Which one shows is the page's to say (workspace-tabs.ts);
// the sidebar's Workspace rows are what change it, so the panel carries no
// tabs of its own. Every part stays mounted while another shows, so the
// live screen keeps streaming behind the phone.

export function MateWorkspace({ mate, busy, tab }: { mate: Doc<"mates">; busy: boolean; tab: WorkspaceTab }) {
  const parts: { id: WorkspaceTab; content: ReactNode }[] = [
    {
      id: "computer",
      content: (
        <div className="pt-1">
          <MateScreen mate={mate} busy={busy} />
          <p className="mt-2 text-center text-xs text-muted-foreground sm:mt-2.5 sm:text-sm">{mate.name}&apos;s screen</p>
        </div>
      ),
    },
    {
      id: "phone",
      content: (
        <div className="flex h-full items-start justify-center py-1">
          <MatePhone mate={mate} />
        </div>
      ),
    },
    {
      id: "routines",
      content: (
        <div className="pt-1">
          <MateRoutines mateId={mate._id} mateName={mate.name} title={false} />
        </div>
      ),
    },
  ];
  return (
    <div className="h-full min-h-0 pb-3 sm:pb-4">
      {parts.map((part) => (
        <div key={part.id} hidden={part.id !== tab} className={cn("h-full overflow-y-auto", part.id !== tab && "hidden")}>
          {part.content}
        </div>
      ))}
    </div>
  );
}
