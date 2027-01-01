// Settings: every page, in the order the navigation
// lists them. This one list feeds the navigation, the access check in the
// settings layout, and the addresses old Admin links are sent to.

import { EDITION_ADMIN_PAGES, EDITION_MOVED, OWN_SERVER } from "./edition-settings";

export type SettingsGroup = "workspace" | "admin";

export interface SettingsPageDef {
  id: string;
  title: string;
  path: string;
  group: SettingsGroup;
  /** Admin pages need an owner or admin; the rest open to any member. */
  adminOnly: boolean;
}

const page = (id: string, title: string, group: SettingsGroup): SettingsPageDef => ({
  id,
  title,
  path: `/settings/${id}`,
  group,
  adminOnly: group === "admin",
});

const PAGES: SettingsPageDef[] = [
  // What the person looking spent.
  page("usage", "Usage", "workspace"),
  page("models", "Models", "workspace"),
  page("skills", "Skills", "workspace"),
  // The looking person's own bots outside Casuro.
  page("outside-agents", "Agents", "workspace"),
  // Only an own server has an address of its own to give the app.
  ...(OWN_SERVER ? [page("iphone", "iPhone app", "workspace")] : []),
  // On an own server it is the server: its name and logo.
  page("organization", OWN_SERVER ? "Server" : "Organization", "admin"),
  page("members", "Members", "admin"),
  page("mates", "Mates", "admin"),
  // What everyone spent, by whom: it shows each person's spending.
  page("org-usage", "Org usage", "admin"),
  page("api-keys", "API keys", "admin"),
];

/** With what this edition adds, each after the page it names (edition-settings.ts). */
export const SETTINGS_PAGES: SettingsPageDef[] = PAGES.flatMap((def) => [
  def,
  ...EDITION_ADMIN_PAGES.filter(({ after }) => after === def.id).map(({ id, title }) => page(id, title, "admin")),
]);

/** Where Settings opens. */
export const SETTINGS_HOME = "/settings/usage";

export interface SettingsViewer {
  isAdmin: boolean;
}

export function canOpenSettingsPage(def: SettingsPageDef, viewer: SettingsViewer): boolean {
  return !def.adminOnly || viewer.isAdmin;
}

export function settingsPageForPath(pathname: string): SettingsPageDef | null {
  return SETTINGS_PAGES.find((def) => pathname === def.path || pathname.startsWith(`${def.path}/`)) ?? null;
}

/**
 * The navigation: the pages a viewer may open, under their group's label.
 * A person's own profile is not here: it is behind the profile button in
 * the sidebar.
 */
export function settingsNavigation(viewer: SettingsViewer): { label: string; pages: SettingsPageDef[] }[] {
  const open = SETTINGS_PAGES.filter((def) => canOpenSettingsPage(def, viewer));
  const groups = [
    { label: "Workspace", pages: open.filter((def) => def.group === "workspace") },
    { label: "Admin", pages: open.filter((def) => def.group === "admin") },
  ];
  return groups.filter((group) => group.pages.length > 0);
}

// Organization's tabs, when it held everything, to the page each became.
const ORGANIZATION_TABS: Record<string, string> = {
  office: "/settings/members",
  mates: "/settings/mates",
  skills: "/settings/skills",
  branding: "/settings/organization",
  settings: "/settings/organization",
};

const MOVED: Record<string, string> = {
  ...EDITION_MOVED,
  "/admin": "/settings/organization",
  "/admin/general": "/settings/organization",
  "/admin/ai-models": "/settings/models",
  "/admin/usage": "/settings/org-usage",
  "/admin/api-keys": "/settings/api-keys",
  "/admin/mates": "/settings/mates",
  "/admin/branding": "/settings/organization",
  "/ai-models": "/settings/models",
  "/settings": SETTINGS_HOME,
  // Branding and Teams and offices set up the retired job board.
  "/settings/branding": "/settings/organization",
  "/settings/teams": "/settings/organization",
};

/**
 * Where an address from before Settings goes now, or null when it has not
 * moved. `tab` is Organization's old tab; the caller keeps the rest of the
 * query (Stripe comes back with one).
 */
export function movedSettingsPath(pathname: string, tab?: string | null): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === "/admin/general" && tab && ORGANIZATION_TABS[tab]) return ORGANIZATION_TABS[tab];
  return MOVED[path] ?? null;
}
