import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { getClerkInstance } from "@clerk/expo";
import { useFlueAgent, type UseFlueAgentResult } from "@flue/react";
import {
  createFlueClient,
  type AgentConversationObservation,
  type FlueClient,
  type FlueConversationMessage,
} from "@flue/sdk";
import { ACCOUNT_HEADER } from "./account-store";
import { env } from "./env";
import { sendOnce } from "./send-once";
import { useAccount } from "./session";

// A mate's Flue conversation, read through the web app's proxy
// (/api/flue/mates/<mateId>) the way the web chat reads it, a page at a
// time. This is the phone's counterpart of apps/web/src/hooks/
// use-flue-conversation.ts, and differs from it in four ways: the URL is
// absolute, every request carries the Clerk session and the selected account
// (there are no cookies here), and coming back to the foreground re-checks
// the conversation, since iOS suspends the app's requests in the background;
// and for the same reason a send that got no answer is made again (./send-once.ts).
// The paging below follows that file; change them together.

/** Messages per page: a mate's run of 50 measured about 0.7 MB. */
const HISTORY_PAGE_SIZE = 50;

export interface MateConversation extends UseFlueAgentResult {
  /** Whether messages older than those loaded exist. */
  hasOlder: boolean;
  /** Whether an older page is being read. */
  loadingOlder: boolean;
  /** Read the next older page and put it in front. A call while one is read shares it. */
  loadOlder(): Promise<void>;
  /** Stop the turn the mate is on. */
  stop(): Promise<void>;
}

interface Older {
  client: FlueClient | undefined;
  /** The window's cursor the pages were read below; a new one drops them. */
  window: string | null | undefined;
  messages: FlueConversationMessage[];
  /** The next page's cursor, or null at the start of the conversation. */
  next: string | null | undefined;
}

const EMPTY_OLDER: Older = { client: undefined, window: undefined, messages: [], next: undefined };

/** The pages as they stand for this client and window: a re-based window starts them over. */
function olderFor(older: Older, client: FlueClient | undefined, window: string | null | undefined): Older {
  return older.client === client && older.window === window
    ? older
    : { client, window, messages: EMPTY_OLDER.messages, next: window };
}

export function mateConversationUrl(mateId: string): string {
  return `${env.appUrl}/api/flue/mates/${mateId}`;
}

export function useMateConversation(mateId: string, accountId: string): MateConversation {
  // The observed window's `before` cursor, which useFlueAgent's snapshot
  // leaves out: read off the observation each time the hook reads it.
  const [seen, setSeen] = useState<{ client: FlueClient; before: string | null | undefined } | null>(null);
  const client = useMemo<FlueClient>(() => {
    const base = createFlueClient({
      url: mateConversationUrl(mateId),
      headers: async () => {
        // Asked of Clerk itself, per request, rather than through a hook: the
        // client must not be rebuilt (which would restart the conversation)
        // each time a hook hands back a new function.
        const session = await getClerkInstance().session?.getToken();
        return {
          ...(session ? { Authorization: `Bearer ${session}` } : {}),
          [ACCOUNT_HEADER]: accountId,
        };
      },
    });
    const paged: FlueClient = {
      ...base,
      send: sendOnce((options) => base.send(options), mateConversationUrl(mateId)),
      observe: (options = {}) => {
        const observation = base.observe({ ...options, limit: HISTORY_PAGE_SIZE });
        return {
          ...observation,
          getSnapshot: () => {
            const snapshot = observation.getSnapshot();
            const before = snapshot.conversation?.before;
            if (snapshot.conversation) {
              setSeen((was) => (was?.client === paged && was.before === before ? was : { client: paged, before }));
            }
            return snapshot;
          },
        } satisfies AgentConversationObservation;
      },
    };
    return paged;
  }, [mateId, accountId]);

  const agent = useFlueAgent({ client, live: "long-poll" });
  const windowBefore = seen && seen.client === client ? seen.before : undefined;

  // Back in the foreground: whatever happened meanwhile is read, and live
  // updates resume from where they stopped.
  const { refresh } = agent;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const [older, setOlder] = useState<Older>(EMPTY_OLDER);
  const current = olderFor(older, client, windowBefore);
  const [loadingOlder, setLoadingOlder] = useState(false);

  // What a read starts from. Kept current as each page lands, ahead of the
  // render, so a caller reading page after page goes on from the last one.
  const latest = useRef({ client, windowBefore, older });
  useLayoutEffect(() => {
    latest.current = { client, windowBefore, older };
  }, [client, windowBefore, older]);
  const reading = useRef<Promise<void> | null>(null);

  const loadOlder = useCallback((): Promise<void> => {
    if (reading.current) return reading.current;
    const from = latest.current;
    const start = olderFor(from.older, from.client, from.windowBefore);
    const cursor = start.next;
    const reader = from.client;
    if (typeof cursor !== "string") return Promise.resolve();
    setLoadingOlder(true);
    const read = reader
      .historyBefore(cursor, { limit: HISTORY_PAGE_SIZE })
      .then((page) => {
        const now = latest.current;
        const base = olderFor(now.older, now.client, now.windowBefore);
        // A page read for a cursor no longer next (the window re-based) is dropped.
        if (now.client !== reader || base.next !== cursor) return;
        const next: Older = { ...base, messages: [...page.messages, ...base.messages], next: page.before };
        latest.current = { ...now, older: next };
        setOlder(next);
      })
      .catch(() => {
        // A 410 means the cursor's stream was reset; the observation re-bases
        // the window and the pages start over. Anything else is retried by
        // scrolling up again.
      })
      .finally(() => {
        reading.current = null;
        setLoadingOlder(false);
      });
    reading.current = read;
    return read;
  }, []);

  const stop = useCallback(async () => {
    try {
      await client.abort();
    } finally {
      refresh();
    }
  }, [client, refresh]);

  const olderMessages = current.messages;
  const messages = useMemo(
    () => (olderMessages.length === 0 ? agent.messages : [...olderMessages, ...agent.messages]),
    [olderMessages, agent.messages],
  );

  return { ...agent, messages, hasOlder: typeof current.next === "string", loadingOlder, loadOlder, stop };
}

/**
 * What an Image needs to show an attachment: the address, and for one the
 * proxy serves, the session and account it asks of every request. Null
 * until the session's token is in hand.
 */
export function useAttachmentSource(uri: string): { uri: string; headers?: Record<string, string> } | null {
  const account = useAccount();
  const local = /^(data|file|blob):/.test(uri);
  const [source, setSource] = useState<{ uri: string; headers?: Record<string, string> } | null>(local ? { uri } : null);
  useEffect(() => {
    if (local) return;
    let live = true;
    void getClerkInstance()
      .session?.getToken()
      .then((session) => {
        if (!live) return;
        setSource({
          uri: uri.startsWith("/") ? `${env.appUrl}${uri}` : uri,
          headers: { ...(session ? { Authorization: `Bearer ${session}` } : {}), [ACCOUNT_HEADER]: account._id },
        });
      });
    return () => {
      live = false;
    };
  }, [uri, local, account._id]);
  return local ? { uri } : source;
}
