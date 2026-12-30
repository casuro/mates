"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { ShimmerText } from "@/components/ui/shimmer-text";

// The top of a thread whose history is read a page at a time
// (src/hooks/use-flue-conversation.ts). An older page is read when the
// reader scrolls up near the top, and also whenever what is loaded does not
// fill the thread: a page can be mostly messages the chat never shows (a
// mate's system notes, its Telegram and Slack exchanges), and a screen
// with nothing to scroll would never ask for more. A page put in front
// keeps the reader where they were.

export interface EarlierMessagesState {
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder(): unknown;
  /** How many messages the thread was handed to draw. */
  count: number;
  /** Whether the history is in; until then nothing can be measured. */
  settled: boolean;
}

export const EarlierMessagesContext = createContext<EarlierMessagesState | null>(null);

/** How close to the top, in pixels, the reader gets before more is read. */
const NEAR_TOP = 800;

export function EarlierMessages() {
  const state = useContext(EarlierMessagesContext);
  const sentinel = useRef<HTMLDivElement>(null);
  // The first message in view and how far below the viewport's top it
  // sat, with the scroll position then, as of the last scroll or layout.
  // When the message has moved but the scroll position has not, what is
  // above it changed - a page went in front, this line's room went, older
  // messages settled to their height - and the reader is put back. When
  // the position moved too, the reader scrolled, or the thread followed a
  // reply streaming in, and that is left alone.
  const anchor = useRef<{ id: string; offset: number; top: number } | null>(null);
  const lastTop = useRef(0);

  const hasOlder = state?.hasOlder ?? false;
  const loadingOlder = state?.loadingOlder ?? false;
  const loadOlder = state?.loadOlder;
  const count = state?.count ?? 0;
  const settled = state?.settled ?? false;

  const viewport = useCallback(
    () => sentinel.current?.closest<HTMLElement>('[data-slot="aui_thread-viewport"]') ?? null,
    [],
  );
  // The message list, the next thing in the thread (thread.aui.tsx).
  const group = useCallback(() => sentinel.current?.nextElementSibling ?? null, []);

  const load = useCallback(() => {
    if (hasOlder && !loadingOlder) void loadOlder?.();
  }, [hasOlder, loadingOlder, loadOlder]);

  // Nothing to scroll yet: read on until the thread fills or the start is
  // in. Only once the thread has drawn what it was handed, which it does
  // from its own store after this renders; measured earlier, a thread
  // about to fill reads as empty.
  const fillNow = useCallback(() => {
    const el = viewport();
    if (!el || !settled || (group()?.childElementCount ?? 0) !== count) return;
    if (el.scrollHeight <= el.clientHeight + NEAR_TOP) load();
  }, [viewport, group, load, count, settled]);
  // For the observers below, which outlive a render.
  const fill = useRef(fillNow);
  useLayoutEffect(() => {
    fill.current = fillNow;
    fillNow();
  }, [fillNow]);

  const mark = useCallback(
    (el: HTMLElement) => {
      const top = el.getBoundingClientRect().top;
      let seen: { id: string; offset: number } | null = null;
      for (const node of Array.from(group()?.children ?? [])) {
        const box = node.getBoundingClientRect();
        const id = node instanceof HTMLElement ? node.dataset.messageId : undefined;
        if (id && box.bottom > top) {
          seen = { id, offset: box.top - top };
          break;
        }
      }
      anchor.current = seen ? { ...seen, top: el.scrollTop } : null;
      lastTop.current = el.scrollTop;
    },
    [group],
  );

  // Watched on the list itself, on its size, and on this line's. Where the
  // browser anchors the scroll itself (Chrome, Firefox) it has moved the
  // scroll position by then and this stands back; Safari does not, and a
  // page going in front would otherwise push the reader down to its start.
  useLayoutEffect(() => {
    const el = viewport();
    const list = group();
    if (!el || !list) return;
    const settle = () => {
      const was = anchor.current;
      const node = was ? list.querySelector(`:scope > [data-message-id="${CSS.escape(was.id)}"]`) : null;
      if (was && node && el.scrollTop === was.top) {
        const moved = node.getBoundingClientRect().top - el.getBoundingClientRect().top - was.offset;
        if (moved !== 0) {
          const behavior = el.style.scrollBehavior;
          el.style.scrollBehavior = "auto";
          el.scrollTop += moved;
          el.style.scrollBehavior = behavior;
        }
      }
      mark(el);
      fill.current();
    };
    settle();
    const listed = new MutationObserver(settle);
    listed.observe(list, { childList: true });
    const resized = new ResizeObserver(settle);
    resized.observe(list);
    if (sentinel.current) resized.observe(sentinel.current);
    return () => {
      listed.disconnect();
      resized.disconnect();
    };
  }, [viewport, group, mark]);

  // Scrolling up near the top: read the next page before the reader gets there.
  useEffect(() => {
    const el = viewport();
    if (!el) return;
    const onScroll = () => {
      const up = el.scrollTop < lastTop.current;
      mark(el);
      if (up && el.scrollTop < NEAR_TOP) load();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [viewport, mark, load]);

  if (!state) return null;
  // The line keeps its height while there is more to read, so the thread
  // below does not jump as it comes and goes.
  return (
    <div ref={sentinel} data-slot="earlier-messages" className={hasOlder ? "flex h-12 justify-center" : undefined}>
      {loadingOlder && (
        <p role="status" className="text-sm">
          <ShimmerText>Loading earlier messages…</ShimmerText>
        </p>
      )}
    </div>
  );
}
