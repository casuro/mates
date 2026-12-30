"use client";

import Link from "next/link";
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
import { NotificationBell } from "@/components/ui/notification-bell";

// The header of a page under Mates that is not one mate's (channels):
// Mates > [page], the crumb a mate's own page wears, then the page's own
// actions and the account on the right, as a mate's own page has them.

export function MatesSectionHeader({
  page,
  actions,
  onPageClick,
  pageClickLabel,
}: {
  page: string;
  actions?: React.ReactNode;
  /** The page's name doubles as the way to edit it, as a mate's name opens its settings. */
  onPageClick?: () => void;
  pageClickLabel?: string;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 pr-2 sm:pr-4">
      <div className="flex min-w-0 items-center gap-2 px-2 sm:px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-2 hidden data-[orientation=vertical]:h-4 sm:block" />
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className="hidden md:block">
              <BreadcrumbLink asChild>
                <Link href="/">Home</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden md:block" />
            <BreadcrumbItem className="min-w-0">
              {onPageClick ? (
                <BreadcrumbPage className="min-w-0 text-sm font-normal text-casuro-dark">
                  <button
                    type="button"
                    onClick={onPageClick}
                    title={pageClickLabel}
                    className="block max-w-full cursor-pointer truncate"
                  >
                    {page}
                  </button>
                </BreadcrumbPage>
              ) : (
                <BreadcrumbPage className="truncate text-sm font-normal text-casuro-dark">{page}</BreadcrumbPage>
              )}
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        {actions}
        <NotificationBell />
      </div>
    </header>
  );
}
