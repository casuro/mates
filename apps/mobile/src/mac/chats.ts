import { readPhotos, type PhoneItem, type PhoneMate, type PhoneNeed, type PhoneState } from "../../../web/src/lib/phone-link/protocol";

// What the phone holds of the Mac's chats, and how they are drawn as rows.
// Pure; tests/phone-on-mac-chats.test.mjs.

export type Chat = {
  /** The oldest first. */
  items: readonly PhoneItem[];
  /** Whether scrolling up may find more. Not known until it was tried. */
  hasOlder: boolean;
  /** Read over the connection that is there now. Without it, these are the ones kept from before. */
  fresh: boolean;
};

export const NO_CHAT: Chat = { items: [], hasOlder: false, fresh: false };

/** The item added at its place, or in place of the one with its id. Its time moves when a queued one has its turn. */
export function withItem(items: readonly PhoneItem[], item: PhoneItem): readonly PhoneItem[] {
  const at = items.findIndex((other) => other.id === item.id);
  if (at >= 0 && items[at].at === item.at) return items.with(at, item);
  const others = at >= 0 ? items.toSpliced(at, 1) : items;
  let place = others.length;
  while (place > 0 && others[place - 1].at > item.at) place--;
  return others.toSpliced(place, 0, item);
}

/**
 * The chat as the Mac just gave it. What was read further up before stays, when the two meet; else there would be a hole between
 * them. `news`: what arrived while it was asked for, which may be newer than the answer.
 */
export function readAgain(before: Chat, items: readonly PhoneItem[], news: readonly PhoneItem[]): Chat {
  const meet = items.length ? before.items.findIndex((item) => item.id === items[0].id) : -1;
  const whole = meet > 0 ? [...before.items.slice(0, meet), ...items] : items;
  return {
    items: news.reduce(withItem, whole),
    hasOlder: meet > 0 ? before.hasOlder : items.length > 0,
    fresh: true,
  };
}

/** As much of a chat as the phone keeps for when the Mac is offline. */
const KEPT_ITEMS = 100;
export const toKeep = (items: readonly PhoneItem[]): readonly PhoneItem[] => items.slice(-KEPT_ITEMS);

/** The list as it is kept: who there is and what was said last. What a mate is at and what it waits for is over by then. */
export const restState = (state: PhoneState): PhoneState => ({
  mac: state.mac,
  mates: state.mates.map((mate) => ({ ...mate, status: "idle", doing: null, since: null, problem: null })),
  needs: [],
});

/** The one that was talked to last comes first; those never talked to stay as the Mac has them. */
export const inOrder = (mates: readonly PhoneMate[]): PhoneMate[] => [...mates].sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));

/** What waits for the person, the oldest first. One of a mate that is gone is nobody's. */
export const openNeeds = (state: PhoneState): { need: PhoneNeed; mate: PhoneMate }[] =>
  [...state.needs]
    .sort((a, b) => a.at - b.at)
    .flatMap((need) => {
      const mate = state.mates.find((one) => one.id === need.mateId);
      return mate ? [{ need, mate }] : [];
    });

/**
 * Whether a message whose sending was cut off arrived after all: one with its words and as many photos that was not there `before`. The box is emptied
 * then, so that nobody sends it twice.
 */
export const arrived = (items: readonly PhoneItem[], text: string, before: ReadonlySet<string>, photos = 0): boolean =>
  items.some((item) => {
    if (item.kind !== "user" || item.routine || before.has(item.id)) return false;
    const { words, names } = readPhotos(item.text);
    return names.length === photos && words.trim() === text.trim();
  });

export type Row =
  | { kind: "time"; id: string; at: number }
  | { kind: "item"; id: string; item: PhoneItem }
  /** What the mate did between two things that were said, in one line. */
  | { kind: "steps"; id: string; steps: PhoneItem[] };

/** An exchange this long after the one before it is headed by its time (lib/thread-rows.ts TIME_GAP_MS). */
const TIME_GAP_MS = 30 * 60_000;

/** The chat as rows. Messages that wait for their turn are the last ones. */
export function rowsOf(items: readonly PhoneItem[]): Row[] {
  const rows: Row[] = [];
  let headed = Number.NEGATIVE_INFINITY;
  for (const item of [...items.filter((one) => !one.queued), ...items.filter((one) => one.queued)]) {
    if (item.kind === "step") {
      const last = rows[rows.length - 1];
      if (last?.kind === "steps") last.steps.push(item);
      else rows.push({ kind: "steps", id: `steps-${item.id}`, steps: [item] });
      continue;
    }
    if (!item.text.trim() && !item.routine) continue;
    if (item.kind === "user" && !item.queued && item.at - headed >= TIME_GAP_MS) {
      headed = item.at;
      rows.push({ kind: "time", id: `time-${item.id}`, at: item.at });
    }
    rows.push({ kind: "item", id: item.id, item });
  }
  return rows;
}

/** How long a mate has been at it. The Mac's clock says since when, and it may be ahead of the phone's. */
export function elapsed(since: number | null, now: number): string {
  if (since === null) return "";
  const s = Math.max(0, Math.floor((now - since) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
