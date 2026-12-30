"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConvex, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

// What was said to a mate on its owner's Macs while Casuro was out of reach
// (convex/mates/macItems.ts), for its chat to draw by time
// (lib/mate-chat/mac-items.ts). The newest are live. Older pages are read
// as far back as the chat itself is loaded, and past its start when the
// reader scrolls there.

type Item = FunctionReturnType<typeof api.mates.macItems.list>["items"][number];

interface Held {
  mateId: Id<"mates">;
  /** Every item seen: one that leaves the live page as others come in stays in the chat. */
  items: ReadonlyMap<string, Item>;
  /** Whether items older than those held exist; null until the first page is in. */
  more: boolean | null;
}

const nothing = (mateId: Id<"mates">): Held => ({ mateId, items: new Map(), more: null });

function withItems(held: Held, page: { items: Item[]; more: boolean }, older: boolean): Held {
  const items = new Map(held.items);
  for (const item of page.items) items.set(item.itemId, item);
  if (items.size === held.items.size && !older && held.more !== null) return held;
  return { ...held, items, more: older || held.more === null ? page.more : held.more };
}

export interface MacItemsResult {
  items: Item[];
  /** The first page is in, or could not be read: the chat does not wait for it any longer. */
  ready: boolean;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder(): Promise<void>;
}

/** `since` is when the oldest loaded message of the conversation was said; null when it has none. */
export function useMacItems(mateId: Id<"mates">, since: number | null): MacItemsResult {
  const convex = useConvex();
  // Through useQueries, which hands a failed read back rather than throwing
  // it: the conversation stands without these.
  const { newest } = useQueries(
    useMemo(() => ({ newest: { query: api.mates.macItems.list, args: { mateId } } }), [mateId]),
  ) as { newest: FunctionReturnType<typeof api.mates.macItems.list> | Error | undefined };

  const [state, setState] = useState<Held>(() => nothing(mateId));
  const own = state.mateId === mateId ? state : nothing(mateId);
  const held = newest && !(newest instanceof Error) ? withItems(own, newest, false) : own;
  if (held !== own) setState(held);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const reading = useRef(false);
  const items = useMemo(() => [...held.items.values()].sort((a, b) => a.at - b.at), [held.items]);
  const oldest = items[0]?.at;
  const hasOlder = held.more === true;

  const read = useCallback((): Promise<void> => {
    if (!hasOlder || oldest === undefined || reading.current) return Promise.resolve();
    reading.current = true;
    return convex
      .query(api.mates.macItems.list, { mateId, before: oldest })
      .then((page) => setState((was) => (was.mateId === mateId ? withItems(was, page, true) : was)))
      .catch((error: unknown) => {
        // Scrolling up again tries again.
        // eslint-disable-next-line no-console -- a failed page read is otherwise silent
        console.warn("[mates] older items from the Mac could not be read", error);
      })
      .finally(() => {
        reading.current = false;
      });
  }, [convex, mateId, hasOlder, oldest]);
  const loadOlder = useCallback(() => {
    setLoadingOlder(true);
    return read().finally(() => setLoadingOlder(false));
  }, [read]);

  const short = hasOlder && since !== null && oldest !== undefined && oldest > since;
  useEffect(() => {
    if (short) void read();
  }, [short, read]);

  return { items, ready: newest !== undefined, hasOlder, loadingOlder, loadOlder };
}
