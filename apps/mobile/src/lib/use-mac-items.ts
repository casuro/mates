import { useCallback, useMemo, useState } from "react";
import { useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Id } from "@/lib/convex";
import { olderPages, withPages, type MacPage } from "@/lib/mac-pages";
import type { MacItem } from "@/lib/mate-chat";

const PAGE_SIZE = 200;

// By name, and read with useQueries, which hands an error back where
// useQuery throws it: a server from before this has no such function, and
// the chat is then simply the conversation.
const list = makeFunctionReference<"query", { mateId: Id<"mates">; before?: number; limit?: number }, MacPage>("mates/macItems:list");

const NONE: readonly MacItem[] = [];

export interface MacItems {
  items: readonly MacItem[];
  /** The first page is in, or there is none to be had. */
  ready: boolean;
  /** Whether items older than those read exist. */
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Read one page further back than the conversation reaches. */
  loadOlder(): void;
}

/**
 * What was said to a mate on its owner's Macs, live, as far back as `since`:
 * the oldest message of the conversation that is loaded, or null when it has
 * none. For one mate's screen; a new mate wants a new one.
 */
export function useMacItems(mateId: Id<"mates">, since: number | null): MacItems {
  const [befores, setBefores] = useState<readonly number[]>([]);
  const [extra, setExtra] = useState(0);
  const queries = useMemo(
    () =>
      Object.fromEntries(
        [undefined, ...befores].map((before) => [
          String(before),
          { query: list, args: { mateId, limit: PAGE_SIZE, ...(before === undefined ? {} : { before }) } },
        ]),
      ),
    [mateId, befores],
  );
  const results = useQueries(queries) as Record<string, MacPage | Error | undefined>;
  const failed = results.undefined instanceof Error;
  const page = (before?: number): MacPage | undefined => {
    const result = results[String(before)];
    return result instanceof Error ? { items: [], more: false } : result;
  };

  const older = olderPages(page, since, extra);
  if (older.befores.join() !== befores.join()) setBefores(older.befores);
  const [known, setKnown] = useState(NONE);
  const items = withPages(known, [page(), ...befores.map(page)]);
  if (items !== known) setKnown(items);

  const loadingOlder = older.loading && page() !== undefined;
  return {
    items,
    ready: failed || page() !== undefined,
    hasOlder: older.more,
    loadingOlder,
    loadOlder: useCallback(() => {
      if (!loadingOlder) setExtra((count) => count + 1);
    }, [loadingOlder]),
  };
}
