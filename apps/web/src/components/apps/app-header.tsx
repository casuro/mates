"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Books } from "@phosphor-icons/react/ssr";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import type { AppPanelKey } from "./app-panels";
import type { AppStatus } from "./types";

// The bar over an app's builder: the way back to the list, the
// app's name and state, and the three dots that open its panels.

const STATUS_LABELS: Record<AppStatus, string> = {
  draft: "Draft",
  live: "Live",
  paused: "Paused",
  deleted: "Deleted",
};

export function AppStatusBadge({ status }: { status: AppStatus }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
        status === "live"
          ? "bg-casuro-cyan/40 text-casuro-dark"
          : status === "paused"
            ? "bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200"
            : "bg-casuro-muted text-casuro-dark/70",
      )}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

export function AppBar({
  name,
  status,
  onOpenPanel,
  isPlaybook,
  actions,
}: {
  name: string | undefined;
  status?: AppStatus;
  onOpenPanel: (panel: AppPanelKey) => void;
  /** The app is on the shelf as a playbook: a badge that opens its tab. */
  isPlaybook?: boolean;
  /** The bar's right end (the way back to the chat, a phone's toggle). */
  actions?: ReactNode;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 print:hidden">
      <div className="flex min-w-0 items-center gap-2 px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className="hidden shrink-0 md:block">
              <BreadcrumbLink asChild>
                <Link href="/library">Library</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden md:block" />
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 truncate font-medium">{name ?? " "}</span>
                {status && <AppStatusBadge status={status} />}
                {isPlaybook ? (
                  <button
                    type="button"
                    onClick={() => onOpenPanel("playbook")}
                    title="This app is on the shelf as a playbook. Manage it."
                    className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-casuro-muted px-2 text-[11px] font-medium text-casuro-dark/75 outline-hidden transition-colors hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/25"
                  >
                    <Books className="size-3" />
                    Playbook
                  </button>
                ) : null}
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="mr-4 flex items-center gap-1.5 sm:gap-2">{actions}</div>
    </header>
  );
}
