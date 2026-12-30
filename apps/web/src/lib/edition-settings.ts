// What Settings and the menus show in this edition (EDITIONS.md).

/**
 * This is somebody's own server: one organization, called the server, with
 * nothing to pay, no other to switch to or make, and no agent that connects
 * by signing in (Dots, and /mcp). It says nothing about how many people are
 * here: what only admins may see or do is asked of their seat (useIsAdmin).
 */
export const OWN_SERVER: boolean = true;

/** Admin pages only this edition has, by the folder they live in under app/settings, and the page each comes after. */
export const EDITION_ADMIN_PAGES: { id: string; title: string; after: string }[] = [{ id: "sign-in", title: "Sign-in", after: "members" }];

/** Old addresses of those pages, to where each is now. */
export const EDITION_MOVED: Record<string, string> = {};
