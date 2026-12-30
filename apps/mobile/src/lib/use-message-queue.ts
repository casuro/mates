import { Directory, File, Paths } from "expo-file-system";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { PickedImage } from "@/lib/attachments";
import { messageQueue, type Queued } from "@/lib/mate-chat";

// The messages waiting for a mate to finish (lib/mate-chat/message-queue.ts),
// kept on the device so they outlive the screen and the app. They go out
// while the mate's chat is open, or when it is next opened.

export type QueuedMessage = Queued<PickedImage>;

/** The key a waiting message is sent with: its own for as long as it waits, over a restart too. */
export const queuedKey = (item: QueuedMessage) => `phone:${item.id}`;

const folder = () => new Directory(Paths.document, "queued-messages");
const fileOf = (mateId: string) => new File(folder(), `${mateId}.json`);

function read(mateId: string): QueuedMessage[] {
  try {
    const file = fileOf(mateId);
    return file.exists ? (JSON.parse(file.textSync()) as QueuedMessage[]) : [];
  } catch {
    return [];
  }
}

function keep(mateId: string, items: QueuedMessage[]) {
  try {
    const file = fileOf(mateId);
    if (!items.length) {
      if (file.exists) file.delete();
      return;
    }
    folder().create({ intermediates: true, idempotent: true });
    file.write(JSON.stringify(items));
  } catch {
    // They still wait for as long as the screen is open.
  }
}

/** Forgets every waiting message: they belong to the person signing out. */
export function clearQueuedMessages() {
  try {
    if (folder().exists) folder().delete();
  } catch {
    // Nothing was kept.
  }
}

export function useMessageQueue(
  mateId: string,
  { open, busy, held, send }: { open: boolean; busy: boolean; held: boolean; send: (item: QueuedMessage, pushed: boolean) => Promise<unknown> },
) {
  const [items, setItems] = useState<QueuedMessage[]>(() => read(mateId));
  const sendNow = useRef(send);
  useLayoutEffect(() => {
    sendNow.current = send;
  });
  const queue = useRef<ReturnType<typeof messageQueue<PickedImage>> | null>(null);
  useEffect(() => {
    const made = messageQueue<PickedImage>({
      saved: read(mateId),
      changed: (next) => {
        keep(mateId, next);
        setItems(next);
      },
      send: (item, pushed) => sendNow.current(item, pushed),
    });
    queue.current = made;
    return () => {
      made.close();
      queue.current = null;
    };
  }, [mateId]);
  useEffect(() => queue.current?.turn({ open, busy, held }), [mateId, open, busy, held]);

  return {
    items,
    take: useCallback((text: string, images: PickedImage[]) => queue.current?.take(text, images) ?? false, []),
    remove: useCallback((id: string) => queue.current?.remove(id), []),
    push: useCallback((id: string) => void queue.current?.push(id), []),
  };
}
