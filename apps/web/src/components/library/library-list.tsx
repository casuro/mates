"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AppWindow, GraduationCap } from "@phosphor-icons/react/ssr";
import { LINE } from "@/components/brand/corners";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { LibraryItem } from "./use-library";

// What a person's mates and they made, as in the Mac app's Library: a line
// each, with the icon of its kind, the latest first.

const KINDS = { app: { word: "App", icon: AppWindow }, lesson: { word: "Lesson", icon: GraduationCap } };

function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return new Date(at).toLocaleDateString(undefined, minutes < 6 * 24 * 60 ? { weekday: "short" } : { month: "short", day: "numeric" });
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function LibraryList({ items, pathname }: { items: LibraryItem[] | undefined; /** The page that is open, whose line is marked. */ pathname: string }) {
  const now = useNow();
  if (!items) {
    return (
      <div className="flex flex-col gap-0.5">
        {["w-3/5", "w-2/5", "w-1/2"].map((width) => (
          <div key={width} className="flex h-8 items-center gap-2 px-2">
            <Skeleton className="size-4 shrink-0 rounded" />
            <Skeleton className={cn("h-2.5", width)} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map(({ id, kind, name, href, at, state }) => {
        const { word, icon: Icon } = KINDS[kind];
        const on = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <li key={id}>
            <Link
              href={href}
              title={state ? `${name}, ${state}` : name}
              aria-current={on ? "page" : undefined}
              className={cn(
                LINE,
                "flex h-8 min-w-0 items-center gap-2 px-2 text-[13px] text-casuro-dark outline-hidden ring-sidebar-ring transition-colors focus-visible:ring-2",
                on ? "bg-sidebar-accent font-medium" : "hover:bg-sidebar-accent/60",
              )}
            >
              <Icon aria-hidden weight="light" className="size-4 shrink-0" />
              <span className="sr-only">{word}</span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {state && <span className="sr-only">{state}</span>}
              <span aria-hidden suppressHydrationWarning className="shrink-0 text-[11px] font-normal whitespace-nowrap text-casuro-dark/50 tabular-nums">
                {ago(at, now)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
