"use client";

import * as React from "react";
import { GearSix, Gift, House, SquaresFour, UserPlus } from "@phosphor-icons/react/ssr";
import { TeamSwitcher } from "@/components/sidebar/team-switcher";
import { ProfileMenu } from "@/components/sidebar/profile-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";

import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { SettingsNav } from "@/components/settings/settings-nav";
import { InviteDialog } from "@/components/org/invite-dialog";
import { OWN_SERVER } from "@/lib/edition-settings";
import { MissionRewards } from "@/components/missions/mission-rewards";
import { ReferralDialog } from "@/components/missions/referral-dialog";
import { ReferralRedeemer } from "@/components/missions/referral-redeemer";
import { MissionsGuide } from "@/components/missions/missions-guide";
import { SidebarMissions } from "@/components/missions/sidebar-missions";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { SETTINGS_HOME } from "@/lib/settings-pages";
import { MatesSidebarPanel } from "@/components/mates/mates-sidebar-panel";
import { useAccount } from "@/components/account-provider";
import { useAppsEnabled } from "@/components/apps/apps-gate";
import { AppsSidebarPanel } from "@/components/apps/apps-sidebar-panel";
import { useCloseSheetOnPick } from "@/components/sidebar/use-close-sheet-on-pick";

type NavIcon = React.ComponentType<{ className?: string; weight?: "light" | "fill" }>;

type Section =
  | "mates"
  | "apps"
  | "settings"
  | "support";

function getSectionFromPathname(pathname: string): Section {
  if (pathname.startsWith("/mates")) return "mates";
  if (pathname === "/apps" || pathname.startsWith("/apps/")) return "apps";
  if (pathname.startsWith("/settings")) return "settings";
  return "mates"; // default, and where "/" lands
}

const NAV_ITEMS: {
  section: Section;
  title: string;
  icon: NavIcon;
  url: string;
}[] = [
  // Home is the Mates page: your mates, and the prompt that asks one.
  { section: "mates", title: "Home", icon: House, url: "/" },
  // Apps, beside Mates, only where the flag is on.
  { section: "apps", title: "Apps", icon: SquaresFour, url: "/apps" },
];

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const { accountId } = useAccount();
  return (
    <>
      {/* Says so when a mission pays, wherever in the app that happens. */}
      {accountId && <MissionRewards organizationId={accountId} />}
      {/* Someone who arrived by a referral link: their code, entered once
          (the server takes it only in an organization they own). */}
      {accountId && <ReferralRedeemer organizationId={accountId} />}
      {/* Once, after the tour: a walk through the ways to earn. */}
      {accountId && <MissionsGuide organizationId={accountId} />}
      <OrganizationSidebar {...props} />
    </>
  );
}

/** The account you are in, at the top of the icon strip; it opens the list to switch. */
function SidebarAccount() {
  return (
    <SidebarHeader>
      <TeamSwitcher />
    </SidebarHeader>
  );
}

/** Your picture at the foot of the icon strip, which opens your menu. */
function SidebarProfile() {
  return (
    <SidebarFooter className="items-center pb-3">
      <ProfileMenu />
    </SidebarFooter>
  );
}

/**
 * One entry of the icon strip, with the tooltip the collapsed strip needs.
 * The page you are on is said by the icon alone: the same dark ink as the
 * rest, filled where they are thin outlines, on no tile.
 */
/** Refer a friend, in an organization the person owns: their code, as a picture and a link to share. */
function ReferNavButton() {
  const { accountId } = useAccount();
  const [open, setOpen] = React.useState(false);
  // Null where referrals are not theirs (missions/referrals.ts).
  const referrals = useQuery(api.missions.referrals.mine, accountId ? { organizationId: accountId } : "skip");
  if (!accountId || !referrals) return null;
  return (
    <>
      <SidebarNavButton title="Refer a friend" icon={Gift} onClick={() => setOpen(true)} />
      <ReferralDialog organizationId={accountId} open={open} onOpenChange={setOpen} />
    </>
  );
}

function SidebarNavButton({
  title,
  icon: Icon,
  isActive,
  onClick,
}: {
  title: string;
  icon: NavIcon;
  isActive?: boolean;
  onClick: () => void;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip={{ children: title, hidden: false }}
        onClick={onClick}
        isActive={isActive}
        className="mx-auto size-8 justify-center p-0 [&>svg]:size-4.5 cursor-pointer text-casuro-dark hover:text-casuro-dark data-[active=true]:bg-transparent data-[active=true]:hover:bg-sidebar-accent/60 data-[active=true]:text-casuro-dark"
      >
        <Icon className="size-4.5" weight={isActive ? "fill" : "light"} />
        <span className="sr-only">{title}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function OrganizationSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const pathname = usePathname();
  const router = useRouter();
  const { setOpen } = useSidebar();
  const { accountId } = useAccount();
  const { isAdmin } = useIsAdmin();
  const [inviting, setInviting] = React.useState(false);
  const appsEnabled = useAppsEnabled();
  const navItems = NAV_ITEMS.filter(
    (item) => item.section !== "apps" || appsEnabled === true,
  );
  const activeSection = getSectionFromPathname(pathname);
  useCloseSheetOnPick(activeSection);
  const handleNavClick = (item: (typeof NAV_ITEMS)[number]) => {
    router.push(item.url);
    setOpen(true);
  };

  return (
    <Sidebar
      collapsible="icon"
      // overflow-clip (not -hidden): a clipped box is not a scroll container,
      // so the tour's scrollIntoView(inline: "center") cannot horizontally
      // scroll the sidebar and leave it stuck offset with no scrollbar.
      className="overflow-clip *:data-[sidebar=sidebar]:flex-row"
      {...props}
    >
      {/* ===== FIRST SIDEBAR: Icon strip ===== */}
      <Sidebar
        collapsible="none"
        className="w-[calc(var(--sidebar-width-icon)+1px)]! border-r"
      >
        <SidebarAccount />

        <SidebarContent>
          <SidebarGroup className="px-1.5">
            <SidebarGroupContent>
              <SidebarMenu className="gap-1.5">
                {/* Main nav items */}
                {navItems.map((item) => (
                  <SidebarNavButton
                    key={item.section}
                    title={item.title}
                    icon={item.icon}
                    isActive={activeSection === item.section}
                    onClick={() => handleNavClick(item)}
                  />
                ))}

              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          <SidebarGroup className="mt-auto px-1.5">
            <SidebarGroupContent>
              <SidebarMenu className="gap-1.5">
                <ReferNavButton />
                {/* Inviting people, for the organization's admins and
                    owners: the mutation refuses anyone else. */}
                {isAdmin && accountId && (
                  <SidebarNavButton
                    title={OWN_SERVER ? "Invite people" : "Invite to workspace"}
                    icon={UserPlus}
                    onClick={() => (OWN_SERVER ? router.push("/settings/members") : setInviting(true))}
                  />
                )}
                {/* Settings, for everyone, last before the profile: what it
                    lists depends on the person's role
                    (components/settings/settings-nav.tsx). */}
                <SidebarNavButton
                  title="Settings"
                  icon={GearSix}
                  isActive={activeSection === "settings"}
                  onClick={() => {
                    router.push(SETTINGS_HOME);
                    setOpen(true);
                  }}
                />
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarProfile />
        {isAdmin && accountId && !OWN_SERVER && <InviteDialog organizationId={accountId} open={inviting} onOpenChange={setInviting} />}
      </Sidebar>

      {/* ===== SECOND SIDEBAR: Detail panel ===== */}
      <Sidebar collapsible="none" className="min-w-0 flex-1">
        {/* The Mates panel draws its own header, with its "+". */}
        {activeSection !== "mates" && (
          <SidebarHeader className="h-12 shrink-0 justify-center px-3.5 py-0">
            <div className="font-display text-[19px] leading-none font-medium tracking-[-0.01em] text-foreground">
              {activeSection === "apps" && "Apps"}
              {activeSection === "settings" && "Settings"}
            </div>
          </SidebarHeader>
        )}

        <SidebarContent>
          {/* Settings: its pages in their groups */}
          {activeSection === "settings" && <SettingsNav />}

          {/* Apps: the workspace's apps */}
          {activeSection === "apps" && appsEnabled && <AppsSidebarPanel />}

          {/* Mates: make one, and the list of yours */}
          {activeSection === "mates" && <MatesSidebarPanel />}

          {/* What a person can still earn, on every page. Home pins
              something to the foot of its panel and places the card above
              it itself; the rest end with it. */}
          {(activeSection === "settings" || activeSection === "apps") && (
            <SidebarMissions className="mt-auto" />
          )}
        </SidebarContent>
      </Sidebar>

      <SidebarRail />
    </Sidebar>
  );
}
