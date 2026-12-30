import list from "../../web/src/lib/mac-release-notes.json";
import pkg from "../package.json";
import type { ReleaseNote, Update } from "./types";

/** What is new in each version, newest first. This is the list of the version that is running; what a newer one brings comes with `Update.notes`, from the feed. */
const notes: ReleaseNote[] = list;

export const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** Where this edition tells its news, `news` of package.json. Without one the card has no picture and no link. */
const { news } = pkg as { news?: string };

/** An address the card may open or draw: only ever a page of our own. */
export function ours(url: unknown, home = news): string | undefined {
  try { const u = new URL(String(url)); return home && u.protocol === "https:" && u.host === new URL(home).host ? u.href : undefined; } catch { return undefined; }
}

/** What came with the version that runs now, or with the newest one since `seen` that has something to tell. `seen`: the last version whose news was up; null after 0.0.1, which did not keep it. */
export const installedNote = (version: string, seen: string | null, all = notes) =>
  all.find((n) => n.text && compare(n.version, version) <= 0 && compare(n.version, seen ?? "0.0.1") > 0);

/** What the feed says of a version that is ready to start. */
export function readyNote(update: Update | undefined, version: string): ReleaseNote | undefined {
  const n = update?.state === "ready" ? update.notes : undefined;
  return n && [n.version, n.title, n.text].every((x) => typeof x === "string" && x) && compare(n.version, version) > 0 ? n : undefined;
}
