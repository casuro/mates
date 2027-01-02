"use client";

import { SidebarMissions } from "@/components/missions/sidebar-missions";
import { Suspense, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useAccount } from "@/components/account-provider";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
} from "@/components/ui/sidebar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ArrowsClockwise, CaretLeft, FinnTheHuman, Hash, Monitor, Phone, Plus } from "@phosphor-icons/react/ssr";
import { SidebarApprovals } from "./mate-approvals";
import { SidebarRequests } from "./mate-requests";
import { SidebarNotices } from "./channel-feed";
import { MateAvatar } from "./mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { SidebarChannels } from "./mate-channels";
import { MateDialog } from "./mate-dialog";
import { NewChannelDialog } from "./new-channel-dialog";
import { PluginBrowser } from "./plugin-browser";
import { SidebarSectionLabel } from "./sidebar-section";
import { approvalsElsewhere } from "@/lib/mate-approvals";
import { workspaceHref, workspaceTab, type WorkspaceTab } from "./workspace-tabs";
import { SidebarProjects } from "@/components/projects/sidebar-projects";
import { cn } from "@/lib/utils";
import { BLOCK, LINE } from "@/components/brand/corners";

// The Mates section of the app sidebar's detail panel, in two compact
// blocks: your mates (each one is a conversation), most recently used
// first, and the channels you are in or watch, under a header whose "+"
// makes another of either. At the foot, the approvals
// waiting on you.

const WORKSPACE_LINKS: { tab: WorkspaceTab; title: string; icon: typeof Monitor }[] = [
  { tab: "computer", title: "Computer", icon: Monitor },
  { tab: "phone", title: "Phone", icon: Phone },
  { tab: "routines", title: "Routines", icon: ArrowsClockwise },
];

/**
 * The open mate's workspace, one row each for its computer, its phone and
 * its routines: a row opens that part beside the chat, and the one that is
 * open closes it again. Reads the address, so it sits under a Suspense.
 */
function MateWorkspaceLinks({ mateId }: { mateId: Id<"mates"> }) {
  const router = useRouter();
  const open = workspaceTab(useSearchParams().get("tab"));
  return (
    <SidebarMenu className="-mx-1 w-auto gap-0.5">
      {WORKSPACE_LINKS.map(({ tab, title, icon: Icon }) => (
        <SidebarMenuItem key={tab}>
          <SidebarMenuButton
            onClick={() => router.replace(workspaceHref(mateId, open === tab ? null : tab), { scroll: false })}
            isActive={open === tab}
            className="h-7 cursor-pointer gap-2 text-[13px]"
          >
            <Icon weight={open === tab ? "fill" : "light"} className="size-4 text-casuro-dark" />
            <span>{title}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

export function MatesSidebarPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const { accountId: orgId } = useAccount();
  const mates = useQuery(
    api.mates.index.list,
    orgId ? { organizationId: orgId as Id<"organizations">, withLocked: true } : "skip"
  );
  // Those of the open mate are above its prompt instead.
  const approvals = approvalsElsewhere(
    useQuery(api.mates.approvals.pendingForOwner, orgId ? { organizationId: orgId as Id<"organizations"> } : "skip"),
    pathname,
  );
  const asked = useQuery(api.mates.requests.waitingOnMe, orgId ? { organizationId: orgId as Id<"organizations"> } : "skip");
  const notices = useQuery(api.mates.feed.recent, orgId ? { organizationId: orgId as Id<"organizations"> } : "skip");
  const waiting = approvals.length > 0 || !!asked?.length || !!notices?.length;
  const [creating, setCreating] = useState(false);
  const [openingChannel, setOpeningChannel] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const openMate = mates?.find((mate) => pathname === `/mates/${mate._id}`);

  return (
    <>
      {/* The panel's own header: its name, and one "+" for both things a
          person makes here, a mate or a channel. As tall as the page's
          own header, so the two read as one line; it stays put while the
          lists scroll. */}
      <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between bg-sidebar pr-2.5 pl-3.5">
        <div className="font-display text-[19px] leading-none font-medium tracking-[-0.01em] text-foreground">Home</div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={!orgId}
              aria-label="New mate or channel"
              title="New mate or channel"
              className={cn(LINE, "flex size-6 cursor-pointer items-center justify-center text-casuro-dark outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-sidebar-accent")}
            >
              <Plus className="size-4" />
            </button>
          </DropdownMenuTrigger>
          {/* One line each, icon then name: what it makes needs no gloss. */}
          <DropdownMenuContent side="bottom" align="start" sideOffset={6} className="w-40 min-w-0 rounded-xl p-1">
            <DropdownMenuItem onSelect={() => setCreating(true)} className="h-7 cursor-pointer gap-2.5 rounded-md px-2 text-[13px] text-casuro-dark">
              <FinnTheHuman weight="light" className="size-4 text-casuro-dark" />
              Mate
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setOpeningChannel(true)} className="h-7 cursor-pointer gap-2.5 rounded-md px-2 text-[13px] text-casuro-dark">
              <Hash weight="light" className="size-4 text-casuro-dark" />
              Channel
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <SidebarGroup className="px-1.5 py-1">
        <SidebarGroupContent id="tour-mates-intro">
          {/* Your mates, each one a conversation. */}
          {openMate ? (
            // On a mate's own page the label's place is the way back to
            // every mate and channel.
            <Link
              href="/"
              className="flex h-7 w-fit items-center gap-1 rounded-md px-2 text-xs font-medium text-sidebar-foreground/70 outline-hidden ring-sidebar-ring transition-colors hover:text-casuro-dark focus-visible:ring-2"
            >
              <CaretLeft className="size-3" />
              Back
            </Link>
          ) : (
            <SidebarSectionLabel title="Mates" />
          )}

          {mates === undefined && (
            <SidebarMenu className="gap-0.5">
              {[0, 1].map((i) => (
                <SidebarMenuItem key={i}>
                  <SidebarMenuSkeleton showIcon />
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          )}

          {mates && mates.length === 0 && (
            <p className="px-2 py-1 text-[11px] leading-relaxed text-muted-foreground">
              A mate is an assistant with its own computer. Give it a name and a job, then talk to it
              here and watch it work.
            </p>
          )}

          {mates && mates.length > 0 && (
            // Each mate is a near-square block: its face over its name, two
            // to a row. On a mate's own page the panel is that mate alone,
            // on a row of its own with its workspace listed beneath it.
            <div className="grid grid-cols-2 gap-1.5 px-1 pt-0.5">
              {openMate && (
                <div className="col-span-2">
                  <div id="tour-mate-block" className={cn(BLOCK, "flex h-12 items-center gap-2.5 bg-casuro-muted px-3 text-casuro-dark")}>
                    <MateAvatar name={openMate.name} shape={openMate.shape} avatar={avatarOf(openMate)} size={26} />
                    <span className="min-w-0 truncate text-[13px] font-medium">{openMate.name}</span>
                  </div>
                  {/* What the tour points at when it shows a mate's workspace. */}
                  <div id="tour-mate-workspace">
                    <div className="-mx-1 mt-3">
                      <SidebarSectionLabel title="Workspace" />
                    </div>
                    <Suspense fallback={null}>
                      <MateWorkspaceLinks mateId={openMate._id} />
                    </Suspense>
                  </div>
                </div>
              )}
              {!openMate && mates.map((mate) => (
                <button
                  key={mate._id}
                  type="button"
                  onClick={() => router.push(`/mates/${mate._id}`)}
                  title={mate.name}
                  className={cn(BLOCK, "flex aspect-[8/7] min-w-0 cursor-pointer flex-col items-center justify-center gap-2 bg-casuro-muted px-2 text-casuro-dark outline-hidden ring-sidebar-ring transition-colors hover:bg-casuro-dark/10 focus-visible:ring-2")}
                >
                  <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={30} />
                  <span className="w-full truncate text-center text-[11px] leading-none font-medium">{mate.name}</span>
                </button>
              ))}
            </div>
          )}

          {/* Work to do, on a board each. */}
          {orgId && !openMate && <SidebarProjects organizationId={orgId as Id<"organizations">} />}

          {/* Where a person meets other people's mates. */}
          {orgId && !openMate && <SidebarChannels organizationId={orgId as Id<"organizations">} />}
        </SidebarGroupContent>

        {orgId && (
          <>
            <NewChannelDialog organizationId={orgId as Id<"organizations">} open={openingChannel} onOpenChange={setOpeningChannel} />
            <MateDialog
              open={creating}
              onOpenChange={setCreating}
              organizationId={orgId as Id<"organizations">}
            />
            <PluginBrowser
              organizationId={orgId as Id<"organizations">}
              mates={mates?.filter((mate) => !mate.locked) ?? []}
              open={browsing}
              onOpenChange={setBrowsing}
            />
          </>
        )}
      </SidebarGroup>

      {/* Pinned to the foot of the panel: what a person can still earn
          (components/missions), and under it, last, the approvals waiting
          on the owner while there are any. */}
      <div className="mt-auto">
      <SidebarMissions />
      {orgId && waiting && (
        <SidebarGroup className="mb-1 px-1.5 py-1">
          <SidebarGroupContent className="px-1">
            <SidebarRequests organizationId={orgId as Id<"organizations">} />
            <SidebarNotices organizationId={orgId as Id<"organizations">} />
            <SidebarApprovals requests={approvals} />
          </SidebarGroupContent>
        </SidebarGroup>
      )}
      </div>
    </>
  );
}
