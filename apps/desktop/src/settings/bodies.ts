import type { ComponentType } from "react";
import General from "./General";
import Models from "./Models";
import Agents from "./Agents";
import ApiKeys from "./ApiKeys";
import Billing from "./Billing";
import IPhone from "./IPhone";
import Logins from "./Logins";
import Mates from "./Mates";
import Members from "./Members";
import Organization from "./Organization";
import OrgUsage from "./OrgUsage";
import type { PageId } from "./pages";
import Plans from "./Plans";
import Servers from "./Servers";
import Skills from "./Skills";
import Usage from "./Usage";
import Wingmate from "./Wingmate";

/** What draws each page. One that is not here yet is not listed, so nothing on screen leads nowhere. */
export const BODIES: Partial<Record<PageId, ComponentType>> = {
  general: General, wingmate: Wingmate, plans: Plans, servers: Servers, logins: Logins, iphone: IPhone, usage: Usage, models: Models, skills: Skills, "outside-agents": Agents,
  organization: Organization, members: Members, mates: Mates, "org-usage": OrgUsage, billing: Billing, "api-keys": ApiKeys,
};
