"use client";

import { useEffect, useState } from "react";
import type { Card } from "@/lib/project-board";
import { ranFor, stateLine, type StateLine as Line } from "@/lib/board-view";
import { StateBadge, type BadgeTone } from "@/components/ui/state-badge";
import { cn } from "@/lib/utils";

const TONE: Record<Line["tone"], BadgeTone> = { quiet: "quiet", working: "blue", waiting: "yellow", failed: "red" };

/** How long since `from`, counted each second. */
function Running({ from }: { from: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{ranFor(now - from)}</span>;
}

/** How a mate or an agent is getting on with a card: a badge, and the question or the reason under it (`whole`: every word). */
export function StateLine({ card, whole, className }: { card: Card; whole?: boolean; className?: string }) {
  const line = stateLine(card);
  if (!line) return null;
  return (
    <div className={cn("text-[12px] leading-[17px]", className)}>
      <p className="flex items-center gap-1.5 text-casuro-dark/70">
        <StateBadge tone={TONE[line.tone]}>{line.label}</StateBadge>
        {line.tone === "working" && card.work?.startedAt && <Running from={card.work.startedAt} />}
      </p>
      {line.detail && (
        <p className={cn("mt-1 break-words text-casuro-dark/70", whole ? "whitespace-pre-wrap" : "line-clamp-2")}>{line.detail}</p>
      )}
    </div>
  );
}
