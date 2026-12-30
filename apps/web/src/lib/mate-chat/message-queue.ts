// Messages typed while the mate works, waiting for their turn. Sent as they
// are typed, Flue would fold them into the turn that is running; here each
// waits until the mate has finished, and then the first goes out as a turn
// of its own. The owner can push one into the running turn, or take it back.

export interface Queued<Image> {
  id: string;
  text: string;
  images: Image[];
}

/** How the conversation stands, as the queue needs it. */
export interface QueueTurn {
  /** The conversation is read, so `busy` can be believed. */
  open: boolean;
  busy: boolean;
  /** Nothing goes out by itself: the last turn was stopped or failed, or there are no credits. */
  held: boolean;
}

/** Between a message being sent and its turn starting the mate looks idle for a moment. */
const SETTLE = 1_200;

/**
 * Whether a message the owner sent has not reached the conversation yet.
 * Flue's status misses it in a new chat: with the first message on its way
 * it reads the conversation again and says "connecting", not "submitted".
 */
export function onItsWay(
  messages: readonly { id: string; role: string; submissionId?: string }[],
  failedSends: readonly { id: string }[],
): boolean {
  return messages.some(
    ({ id, role, submissionId }) => role === "user" && !submissionId && id.startsWith("local:") && !failedSends.some((failed) => failed.id === id),
  );
}

export function messageQueue<Image>({
  saved,
  changed,
  send,
  settle = SETTLE,
}: {
  /** What was still waiting when the app was last open. */
  saved: Queued<Image>[];
  /** The queue as it is now, to be drawn and kept. */
  changed: (items: Queued<Image>[]) => void;
  /** Sends one; `pushed` says the owner asked for it. Rejects when it did not go. */
  send: (item: Queued<Image>, pushed: boolean) => Promise<unknown>;
  settle?: number;
}) {
  let items = saved;
  let turn: QueueTurn = { open: false, busy: true, held: false };
  let sending = 0;
  // A send that failed is not tried again until the owner sends something.
  let failed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let made = 0;

  const set = (next: Queued<Image>[]) => {
    items = next;
    changed(items);
  };
  const waits = () => turn.held || failed;
  const plan = () => {
    clearTimeout(timer);
    if (!turn.open || turn.busy || waits() || sending || !items.length) return;
    timer = setTimeout(() => void go(items[0].id, false), settle);
  };
  const go = async (id: string, pushed: boolean) => {
    const at = items.findIndex((item) => item.id === id);
    if (at < 0) return;
    const item = items[at];
    clearTimeout(timer);
    sending++;
    if (pushed) failed = false;
    set(items.filter((other) => other !== item));
    try {
      await send(item, pushed);
    } catch {
      failed = true;
      set([...items.slice(0, at), item, ...items.slice(at)]);
    }
    sending--;
    plan();
  };

  return {
    /** Takes a message the owner sent if it has to wait; false when it can go straight out. */
    take: (text: string, images: Image[]): boolean => {
      if (!turn.busy && !sending && (waits() || !items.length)) {
        failed = false;
        return false;
      }
      set([...items, { id: `${Date.now()}-${++made}`, text, images }]);
      plan();
      return true;
    },
    remove: (id: string) => {
      set(items.filter((item) => item.id !== id));
      plan();
    },
    /** Sends one now, into the turn that is running if there is one. */
    push: (id: string) => go(id, true),
    turn: (now: QueueTurn) => {
      turn = now;
      plan();
    },
    close: () => {
      clearTimeout(timer);
      turn = { open: false, busy: true, held: true };
    },
  };
}
