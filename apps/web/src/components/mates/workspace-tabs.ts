// A mate's workspace is its computer, its phone and its routines. Which one
// is open is said by the page's address (/mates/[id]?tab=phone), so the
// sidebar, a notification's link and the panel itself all agree; no tab in
// the address means the workspace is closed.

export const WORKSPACE_TABS = ["computer", "phone", "routines"] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

export function workspaceTab(value: string | null | undefined): WorkspaceTab | null {
  return WORKSPACE_TABS.find((tab) => tab === value) ?? null;
}

export function workspaceHref(mateId: string, tab: WorkspaceTab | null) {
  return tab ? `/mates/${mateId}?tab=${tab}` : `/mates/${mateId}`;
}
