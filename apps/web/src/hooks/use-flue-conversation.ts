"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFlueAgent, type UseFlueAgentResult } from "@flue/react";
import {
  createFlueClient,
  type AgentConversationObservation,
  type ConversationLiveMode,
  type FlueClient,
  type FlueConversationMessage,
} from "@flue/sdk";
import { alreadyTaken } from "@/lib/mate-chat/send-keys";

// A Flue conversation read a page at a time. useFlueAgent hydrates the whole
// history in one response, and a long conversation outgrows what a
// serverless host may answer (about 6 MB, refused as a 413 with no body), so the chat
// sat on its skeleton for good: a mate with a few weeks of browser work
// carries well over a thousand messages, most of the weight in tool output.
// The hook takes a client, so the one it gets observes only the newest page;
// the window still grows with live updates, and older pages are read on
// demand with historyBefore and put in front of it.

/** Messages per page: a mate's run of 50 measured about 0.7 MB. */
export const HISTORY_PAGE_SIZE = 50;

/** One older page as read: its messages, oldest first, and whether more lie beyond. */
export interface OlderPage {
  messages: FlueConversationMessage[];
  more: boolean;
}

export interface UseFlueConversationResult extends UseFlueAgentResult {
  /** Whether messages older than those loaded exist. */
  hasOlder: boolean;
  /** Whether an older page is being read. */
  loadingOlder: boolean;
  /**
   * Read the next older page and put it in front. Resolves with the page,
   * or null when none is left or it could not be read; a call while one is
   * read shares it.
   */
  loadOlder(): Promise<OlderPage | null>;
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

export function useFlueConversation({
  url,
  live,
}: {
  url: string | undefined;
  live?: ConversationLiveMode;
}): UseFlueConversationResult {
  // The observed window's `before` cursor, which useFlueAgent's snapshot
  // leaves out: read off the observation each time the hook reads it. Kept
  // with the client it came from, so another conversation starts clean.
  const [seen, setSeen] = useState<{ client: FlueClient; before: string | null | undefined } | null>(null);
  const client = useMemo<FlueClient | undefined>(() => {
    if (url === undefined || typeof window === "undefined") return undefined;
    const base = createFlueClient({ url });
    const paged: FlueClient = {
      ...base,
      send: (options) =>
        base.send(options).catch((error: unknown) => {
          // Sent again under its key, and it had arrived the first time.
          const submissionId = options.idempotencyKey ? alreadyTaken(error) : null;
          if (!submissionId) throw error;
          return { submissionId, streamUrl: url, offset: "-1", uid: "", deduplicated: true };
        }),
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
  }, [url]);
  const agent = useFlueAgent({ client, live });
  const windowBefore = seen && seen.client === client ? seen.before : undefined;

  // Older pages belong to the window they were read below: a re-based
  // window (a reset conversation, a refresh, another conversation) starts
  // them over.
  const [older, setOlder] = useState<Older>(EMPTY_OLDER);
  const current = olderFor(older, client, windowBefore);
  const [loadingOlder, setLoadingOlder] = useState(false);

  // What a read starts from. Kept current as each page lands, ahead of the
  // render, so a caller reading page after page goes on from the last one.
  const latest = useRef({ client, windowBefore, older });
  useLayoutEffect(() => {
    latest.current = { client, windowBefore, older };
  }, [client, windowBefore, older]);
  const reading = useRef<Promise<OlderPage | null> | null>(null);

  const loadOlder = useCallback((): Promise<OlderPage | null> => {
    if (reading.current) return reading.current;
    const from = latest.current;
    const start = olderFor(from.older, from.client, from.windowBefore);
    const cursor = start.next;
    const reader = from.client;
    if (!reader || typeof cursor !== "string") return Promise.resolve(null);
    setLoadingOlder(true);
    const read = reader
      .historyBefore(cursor, { limit: HISTORY_PAGE_SIZE })
      .then((page) => {
        const now = latest.current;
        const base = olderFor(now.older, now.client, now.windowBefore);
        // A page read for a cursor no longer next (the window re-based) is dropped.
        if (now.client !== reader || base.next !== cursor) return null;
        const next: Older = { ...base, messages: [...page.messages, ...base.messages], next: page.before };
        latest.current = { ...now, older: next };
        setOlder(next);
        return { messages: page.messages, more: typeof page.before === "string" };
      })
      .catch((error: unknown) => {
        // A 410 means the cursor's stream was reset; the observation re-bases
        // the window and the pages start over. Anything else may be retried
        // by scrolling up again.
        // eslint-disable-next-line no-console -- a failed page read is otherwise silent
        console.warn("[flue] older messages could not be read", error);
        return null;
      })
      .finally(() => {
        reading.current = null;
        setLoadingOlder(false);
      });
    reading.current = read;
    return read;
  }, []);

  const olderMessages = current.messages;
  const messages = useMemo(
    () => (olderMessages.length === 0 ? agent.messages : [...olderMessages, ...agent.messages]),
    [olderMessages, agent.messages],
  );

  return {
    ...agent,
    messages,
    hasOlder: typeof current.next === "string",
    loadingOlder,
    loadOlder,
  };
}
