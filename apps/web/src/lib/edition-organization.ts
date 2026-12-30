import type { NewOrganizationExtras } from "./org-routing";

// Making an organization on the first-run page. An edition with sign-up
// rules or codes of its own replaces this file (EDITIONS.md).

/** Whether somebody may make one: asked before the form is shown. */
export async function mayMakeOrganization(_email: string, _user: () => Promise<object | null>): Promise<boolean> {
  return true;
}

/** What createOrganization is given besides, read off the page's address. */
export function organizationExtras(_search: { [key: string]: string | string[] | undefined } | undefined): NewOrganizationExtras {
  return {};
}
