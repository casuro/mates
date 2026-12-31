// How long the spinner behind sign-in stands before the screen says that the
// place cannot be reached. Convex tries for ever and says nothing, so the
// wait is counted here, a second at a time: while iOS has the app asleep
// nothing counts. Pure; tests/mobile-patience.test.mjs.

/** As long as one request may take on a slow network (server-session.ts). */
export const PATIENCE = 20;

/** `heard`: the place's Convex has answered at least once. */
export type Wait = { seconds: number; heard: boolean };
export const NO_WAIT: Wait = { seconds: 0, heard: false };

/** A second later. The first answer starts the count over, once: a slow network has as long again to load the account. */
export const secondLater = (wait: Wait, heard: boolean): Wait => ({
  seconds: heard && !wait.heard ? 0 : wait.seconds + 1,
  heard: heard || wait.heard,
});

export const outOfReach = (wait: Wait): boolean => wait.seconds >= PATIENCE;
