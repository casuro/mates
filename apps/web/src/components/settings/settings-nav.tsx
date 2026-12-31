"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  Buildings,
  ChartBar,
  CreditCard,
  Cube,
  DeviceMobile,
  Key,
  Lightning,
  PlugsConnected,
  Robot,
  SignIn,
  Users,
  ChartLineUp,
} from "@phosphor-icons/react/ssr";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useAccount } from "@/components/account-provider";
import { OWN_SERVER } from "@/lib/edition-settings";
import { settingsNavigation } from "@/lib/settings-pages";

// The Settings pages in their groups (lib/settings-pages.ts), in the
// sidebar's detail panel. A group a person may not open is not listed.

const ICONS: Record<string, typeof Buildings> = {
  models: Cube,
  skills: Lightning,
  "outside-agents": PlugsConnected,
  iphone: DeviceMobile,
  organization: Buildings,
  members: Users,
  "sign-in": SignIn,
  mates: Robot,
  usage: ChartLineUp,
  "org-usage": ChartBar,
  billing: CreditCard,
  "api-keys": Key,
};

export function SettingsNav() {
  const pathname = usePathname();
  const router = useRouter();
  const { isAdmin } = useIsAdmin();
  const { accountName } = useAccount();
  const groups = settingsNavigation({ isAdmin });

  return (
    <div id="tour-settings-nav">
      {groups.map((group) => (
        <SidebarGroup key={group.label} className="py-1.5">
          <SidebarGroupLabel className="h-7 text-[12px] font-normal text-casuro-dark/50">
            {/* An own server has no workspace beside others: it goes by its own's name. */}
            <span className="truncate">{(OWN_SERVER && group.label === "Workspace" && accountName) || group.label}</span>
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu className="gap-0.5">
              {group.pages.map((def) => {
                const Icon = ICONS[def.id];
                return (
                  <SidebarMenuItem key={def.id}>
                    <SidebarMenuButton
                      onClick={() => router.push(def.path)}
                      isActive={pathname === def.path || pathname.startsWith(`${def.path}/`)}
                      className="h-8 cursor-pointer text-[13px] font-normal text-casuro-dark data-[active=true]:font-medium"
                    >
                      <Icon className="size-4" weight="light" />
                      <span>{def.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </div>
  );
}
