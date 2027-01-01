import { Bars, Bot, Box, Building, Card, Chart, Gauge, Key, Lock, Plug, Server, Sliders, Smartphone, Users, Wing, Zap, type Icon } from "../icons";

// Settings' pages, in the order the sidebar lists them. This one list feeds the sidebar and says who may open
// what. The cloud's are the web app's (apps/web/src/lib/settings-pages.ts), under the same names.

export type PageId = "general" | "wingmate" | "plans" | "servers" | "logins" | "iphone" | "usage" | "models" | "skills" | "outside-agents" | "organization" | "members" | "mates" | "org-usage" | "billing" | "api-keys";
/** "app": this app's own, always there. "workspace": everyone's in the organization. "admin": its admins' and owners'. */
export type PageGroup = "app" | "workspace" | "admin";
export type PageDef = { id: PageId; title: string; group: PageGroup; icon: Icon };

export const PAGES: PageDef[] = [
  { id: "general", title: "General", group: "app", icon: Sliders },
  { id: "wingmate", title: "Wingmate", group: "app", icon: Wing },
  { id: "plans", title: "Plans", group: "app", icon: Gauge },
  { id: "servers", title: "Servers", group: "app", icon: Server },
  { id: "logins", title: "Logins", group: "app", icon: Lock },
  { id: "iphone", title: "iPhone", group: "app", icon: Smartphone },
  { id: "usage", title: "Usage", group: "workspace", icon: Chart },
  { id: "models", title: "Models", group: "workspace", icon: Box },
  { id: "skills", title: "Skills", group: "workspace", icon: Zap },
  { id: "outside-agents", title: "Agents", group: "workspace", icon: Plug },
  { id: "organization", title: "Organization", group: "admin", icon: Building },
  { id: "members", title: "Members", group: "admin", icon: Users },
  { id: "mates", title: "Mates", group: "admin", icon: Bot },
  { id: "org-usage", title: "Org usage", group: "admin", icon: Bars },
  { id: "billing", title: "Billing", group: "admin", icon: Card },
  { id: "api-keys", title: "API keys", group: "admin", icon: Key },
];

/** Who is looking: whether they are signed in at Mates Cloud, whether they run its organization, whether agents outside Casuro can be connected there, whether Wingmate is here, and whether it is a server of their own. */
export type Viewer = { cloud: boolean; admin: boolean; agents: boolean; wingmate: boolean; own?: boolean };
/** Not here on a server of one's own: its people are kept in its web app, and nothing there is charged. The app refuses them too (electron/cloud/settings.cjs). */
const NOT_OWN: PageId[] = ["members", "billing"];
export const canOpen = (page: PageDef, who: Viewer) => (page.group === "app" ? page.id !== "wingmate" || who.wingmate : who.cloud && (page.group === "workspace" ? page.id !== "outside-agents" || who.agents : who.admin && !(who.own && NOT_OWN.includes(page.id))));
/** What a page is called on a server of the person's own. */
export const titleOf = (page: PageDef, own?: boolean) => (own && page.id === "organization" ? "Server" : page.title);
export const pagesFor = (who: Viewer) => PAGES.filter((p) => canOpen(p, who)).map((p) => ({ ...p, title: titleOf(p, who.own) }));
