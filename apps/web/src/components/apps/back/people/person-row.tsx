"use client";

import type { AppMember } from "@/components/apps/types";
import { ROLE_LABELS } from "./roles";
import { cn } from "@/lib/utils";
import { BLOCK } from "@/components/brand/corners";

// One person who may open the app: their initial, their address, their
// role, and a quiet way to take them off.
export function PersonRow({
  member,
  removing,
  onRemove,
}: {
  member: AppMember;
  removing: boolean;
  onRemove: () => void;
}) {
  const initial = member.email.charAt(0).toUpperCase();
  return (
    <li className={cn(BLOCK, "group flex items-center gap-3 px-2 py-2 transition-colors hover:bg-casuro-muted")}>
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-casuro-muted text-[12px] font-medium text-casuro-dark/70 group-hover:bg-background"
      >
        {initial}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-casuro-dark" title={member.email}>
          {member.email}
        </p>
        <p className="text-[11px] text-casuro-dark/55">{ROLE_LABELS[member.role]}</p>
      </div>
      <button
        type="button"
        onClick={onRemove}
        disabled={removing}
        aria-label={`Remove ${member.email}`}
        className="h-7 shrink-0 rounded-full px-3 text-[12px] text-casuro-dark/55 transition-colors hover:bg-background hover:text-destructive disabled:opacity-50"
      >
        {removing ? "Removing…" : "Remove"}
      </button>
    </li>
  );
}
