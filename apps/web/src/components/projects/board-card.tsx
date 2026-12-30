"use client";

import { ArrowRight } from "@phosphor-icons/react/ssr";
import type { Card, Who } from "@/lib/project-board";
import { age, whoKey } from "@/lib/board-view";
import { BLOCK } from "@/components/brand/corners";
import { cn } from "@/lib/utils";
import { StateLine } from "./state-line";
import { WhoFace } from "./who";

/** What a card shows: its title, how the work stands when that says something, who made it, who does it, and its age. */
export function CardFace({ card, now, className }: { card: Card; now: number; className?: string }) {
  const same = card.assignee && whoKey(card.assignee) === whoKey(card.creator);
  return (
    <div
      className={cn(
        BLOCK,
        "border px-2.5 py-2 text-left transition-colors",
        card.needsYou
          ? "border-casuro-yellow/70 bg-[color-mix(in_srgb,var(--color-casuro-yellow)_11%,var(--popover))]"
          : "border-casuro-dark/[0.08] bg-popover group-hover/card:border-casuro-dark/20",
        className,
      )}
    >
      <p className="line-clamp-3 text-[13px] leading-[18px] break-words text-casuro-dark">{card.title}</p>
      <StateLine card={card} className="mt-1.5" />
      <div className="mt-2 flex items-center gap-1.5 text-[11px] leading-4 text-casuro-dark/60">
        {/* Held to its share, so that one long name never squeezes a short one away. */}
        <Named who={card.creator} className={card.assignee && !same ? "max-w-[45%] shrink-0" : undefined} />
        {card.assignee && !same && (
          <>
            <ArrowRight aria-label="given to" className="size-2.5 shrink-0 text-casuro-dark/40" />
            <Named who={card.assignee} />
          </>
        )}
        <span className="ml-auto shrink-0 pl-1 tabular-nums">{age(now - card.createdAt)}</span>
      </div>
    </div>
  );
}

function Named({ who, className }: { who: Who; className?: string }) {
  return (
    <span title={who.name} className={cn("flex min-w-0 items-center gap-1", className)}>
      <WhoFace who={who} size={16} />
      <span className="min-w-0 truncate">{who.name}</span>
    </span>
  );
}
