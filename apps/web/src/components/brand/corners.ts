// The corners the signed-in app shares, by the kind of surface they are
// on, so that two of a kind are never rounded differently. Controls keep
// their own: buttons, fields and switches are pills (rounded-full).
// Dialogs are CARD's corner and menus PANEL's, with BLOCK rows inside; the
// primitives in components/ui say so themselves.

/** A table or a list on a tinted slab. */
export const SLAB = "rounded-[22px]";
/** A row that lights up inside a slab, clear of the slab's own corners. */
export const SLAB_ROW = "rounded-xl";
/** A card one opens: a mate, an app to start from. */
export const CARD = "rounded-2xl";
/** An outlined panel, a picture or a window. */
export const PANEL = "rounded-xl";
/** A small tinted block: a mate in the sidebar, a row on the page. */
export const BLOCK = "rounded-lg";
/** A line in the sidebar or in a panel, and the small keys beside it. */
export const LINE = "rounded-md";
