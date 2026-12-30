"use client";

import type { ReactNode } from "react";
import { AppCover } from "@/components/apps/app-cover";
import { cn } from "@/lib/utils";
import { PANEL } from "@/components/brand/corners";

/** A small white pill drawn over the picture. */
export const PICTURE_BUTTON =
  "flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-background px-3 text-[12px] font-medium text-casuro-dark shadow-sm outline-hidden transition-colors hover:bg-casuro-muted focus-visible:ring-1 focus-visible:ring-casuro-dark/20 disabled:cursor-default disabled:opacity-60";

// The playbook's picture as the library will show it; the ways to change
// it appear over it on hover (and stay while it uploads).
export function ShelfPreview({
  coverUrl,
  title,
  actions,
  busy,
}: {
  coverUrl: string | null;
  title: string;
  actions?: ReactNode;
  busy?: boolean;
}) {
  return (
    <AppCover url={coverUrl} name={title || "A"} className={cn(PANEL, "group w-full text-[28px]")}>
      {actions ? (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-center gap-2 bg-casuro-dark/15 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100",
            busy && "opacity-100",
          )}
        >
          {actions}
        </div>
      ) : null}
    </AppCover>
  );
}
