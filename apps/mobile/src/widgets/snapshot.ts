import { mateCharacter } from "../lib/mate-look";

// What the widgets know (targets/widgets): a small list of the mates, kept in
// the App Group both can read, since a widget runs without the app. Names and
// states only: never what a mate said, nor what it asks. Pure;
// tests/mobile-widgets.test.mjs. What is changed here changes in
// targets/widgets/Snapshot.swift and targets/notification-service/WidgetNews.swift.

/** Another number is another shape: a widget of another version shows nothing in place of something wrong. */
export const VERSION = 1;
/** Its name in the App Group. */
export const KEY = "widgets";

/** More would only make it large: a widget shows six, and its settings list the rest. */
export const MOST = 40;
const NAME_MAX = 40;
/**
 * "Working" is only known while the app or a push says so, and neither comes
 * when a mate is done on the quiet: it holds this long after it was last seen.
 */
export const WORK_MS = 10 * 60_000;
/** A request on a Mac has no end, and nothing tells the phone once it was answered there. */
export const MAC_NEED_MS = 6 * 60 * 60_000;

export type Place = "cloud" | "server" | "mac";

export type WidgetMate = {
  id: string;
  name: string;
  /** Its animal, which is the name of its picture in the widget. */
  face: string;
  /** When it last did or was asked something. */
  at: number | null;
  /** It waits for the person until then. */
  needsUntil?: number;
  /** It was working, and may be taken for it until then. */
  workUntil?: number;
};

export type Snapshot = {
  v: typeof VERSION;
  place: Place;
  /** The account it is of, as a push names it; on a Mac, the Mac. */
  account: string;
  /** Whether a mate can be called here: not on a Mac. */
  talks: boolean;
  /** What a link has to carry to start a call (`mayTalk`). */
  key: string;
  mates: WidgetMate[];
};

/** A mate as the app knows it. */
export type Source = {
  id: string;
  name: string;
  shape?: string | null;
  at: number | null;
  /** Until when it waits for the person; "open" when nobody can say. */
  needs?: number | "open" | null;
  /** When it was last seen working; "now" while it is. */
  workingAt?: number | "now" | null;
};

/** What an id looks like, the server's and the Mac's (apps/desktop/electron/store.cjs). */
export const MATE_ID = /^[\w-]{1,64}$/;

const rank = (mate: WidgetMate, now: number) => ((mate.needsUntil ?? 0) > now ? 0 : (mate.workUntil ?? 0) > now ? 1 : 2);

/** Who needs the person first, then who is working, then who was last talked to. The widget sorts again, as time passes. */
export const inOrder = (mates: readonly WidgetMate[], now: number): WidgetMate[] =>
  [...mates].sort((a, b) => rank(a, now) - rank(b, now) || (b.at ?? 0) - (a.at ?? 0));

/** The moment kept from before while it is good for a while longer, so that the same news is the same snapshot. */
const until = (before: number | undefined, from: number, lasts: number) =>
  before !== undefined && before > from + lasts / 2 && before <= from + lasts ? before : from + lasts;

/** `was`: the snapshot there is, which a push may have changed while the app was away. Of another account, it counts for nothing. */
export function snapshotOf(
  { place, account, mates }: { place: Place; account: string; mates: readonly Source[] },
  was: Snapshot | null,
  now: number,
  newKey: () => string,
): Snapshot {
  const same = was?.account === account && was.place === place ? was : null;
  const all = mates
    .filter((mate) => MATE_ID.test(mate.id))
    .map((mate): WidgetMate => {
      const before = same?.mates.find((one) => one.id === mate.id);
      // A push tells when it replied; the list only when it was last asked.
      const at = Math.max(mate.at ?? 0, before?.at ?? 0) || null;
      const needsUntil = mate.needs === "open" ? until(before?.needsUntil, now, MAC_NEED_MS) : (mate.needs ?? 0);
      // Seen working before the last push about it: that push said it was done.
      const seen = mate.workingAt === "now" ? now : (mate.workingAt ?? 0);
      const workingAt = seen >= (before?.at ?? 0) ? seen : 0;
      const workUntil = workingAt ? until(before?.workUntil, workingAt, WORK_MS) : 0;
      return {
        id: mate.id,
        name: [...mate.name.replace(/\s+/g, " ").trim()].slice(0, NAME_MAX).join("") || "Mate",
        face: mateCharacter(mate.id, mate.shape),
        at,
        ...(needsUntil > now ? { needsUntil } : {}),
        ...(workUntil > now ? { workUntil } : {}),
      };
    });
  return { v: VERSION, place, account, talks: place !== "mac", key: same?.key ?? newKey(), mates: inOrder(all, now).slice(0, MOST) };
}

/** What was kept; null when it is none, or of another version of the app. */
export function readSnapshot(kept: string | null): Snapshot | null {
  try {
    const said = JSON.parse(kept ?? "null") as Snapshot | null;
    return said?.v === VERSION && typeof said.account === "string" && typeof said.key === "string" && Array.isArray(said.mates) ? said : null;
  } catch {
    return null;
  }
}

/**
 * Whether a link may start a call. A call turns the microphone on and is paid
 * for, and any app or web page can open a mates:// link. So a link only does
 * it with the key of the snapshot: random, readable by this app and its
 * extensions alone, and another one for each account. iOS hands a widget's
 * link to this app and no other, so the key is not seen on the way. Without
 * it, the link opens the chat and no more.
 */
export const mayTalk = (link: { talk: boolean; key: string | null }, snapshot: Snapshot | null): boolean =>
  link.talk && snapshot !== null && snapshot.talks && snapshot.key.length >= 32 && link.key === snapshot.key;
