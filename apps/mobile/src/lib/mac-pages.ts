import type { MacItem } from "./mate-chat";

// What was said to a mate on a Mac while Casuro was out of reach
// (convex/mates/macItems.ts), read a page at a time from the newest back, so
// that it reaches as far as the conversation on screen does. Pure;
// tests/mobile-mac-items.test.mjs. lib/use-mac-items.ts reads the pages.

export interface MacPage {
  /** Oldest first. */
  items: MacItem[];
  /** Whether there are older ones. */
  more: boolean;
}

/**
 * The older pages to read, by what each is `before`: as many as reach back
 * to `from`, the oldest message loaded, and `extra` more that were asked for
 * by scrolling up. `page` answers with a page once it is in.
 */
export function olderPages(
  page: (before?: number) => MacPage | undefined,
  from: number | null,
  extra: number,
): { befores: number[]; more: boolean; loading: boolean } {
  const befores: number[] = [];
  let current = page();
  let asked = extra;
  while (current?.more && current.items.length) {
    const oldest = current.items[0].at;
    const reaches = from === null || oldest < from;
    if (reaches && asked-- <= 0) break;
    // Every page is older than the last, or there is nothing to go on from.
    if (befores.length && oldest >= befores[befores.length - 1]) return { befores, more: false, loading: false };
    befores.push(oldest);
    current = page(oldest);
  }
  return { befores, more: current?.more ?? false, loading: current === undefined };
}

/** `known` with what the pages bring. An item never changes, so one seen stays while its page is read again. */
export function withPages(known: readonly MacItem[], pages: readonly (MacPage | undefined)[]): readonly MacItem[] {
  const ids = new Set(known.map((item) => item.itemId));
  const fresh: MacItem[] = [];
  for (const item of pages.flatMap((page) => page?.items ?? [])) {
    if (ids.has(item.itemId)) continue;
    ids.add(item.itemId);
    fresh.push(item);
  }
  return fresh.length ? [...known, ...fresh].sort((a, b) => a.at - b.at) : known;
}
