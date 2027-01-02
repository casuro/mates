export const SCREENS = ["share", "share-first", "locked", "allow", "routines", "add", "changed", "prepared", "share-own", "add-own", "allow-own"] as const;
export type Screen = (typeof SCREENS)[number];
