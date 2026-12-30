// What a reply may show and open, as the web's chat has it
// (apps/web/src/lib/stored-picture.ts): pictures from our own file storage
// are drawn, any other stays a link. An address of a model's choosing that
// loads by itself would tell its server whatever was written into it.

const STORED_PATH = /^\/api\/storage\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function read(url: string): { origin: string; path: string } | null {
  const parts = /^(https?:\/\/[^/?#\\]+)([^?#\\]*)/i.exec(url);
  return parts ? { origin: parts[1].toLowerCase(), path: parts[2] } : null;
}

/** `storage` is the address of the Convex deployment the app talks to. */
export function isStoredPicture(src: string, storage: string): boolean {
  const at = read(src);
  return at !== null && at.origin === read(storage)?.origin && STORED_PATH.test(at.path);
}

/** One of ours whose address is still being typed out: nothing is shown for it yet. */
export function isArrivingPicture(src: string, storage: string): boolean {
  const whole = `${read(storage)?.origin}/api/storage/`;
  return !isStoredPicture(src, storage) && src.length > 8 && (whole.startsWith(src) || src.startsWith(whole));
}

/** A link in a reply opens a web page or a mail, never another app by its own scheme. */
export function isOpenable(href: string): boolean {
  return /^(?:https?:\/\/[^/]|mailto:)/i.test(href);
}
