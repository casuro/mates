// Where a picture a mate made is served from: this deployment's Convex
// file storage (convex/mates/images.ts). The chat's Markdown draws only
// those. Any other image address in a reply stays a link, another Convex
// project's storage included, so text a model was fed cannot make the page
// fetch or show an address of its choosing.

const convexOrigin = () => {
  try {
    return new URL(process.env.NEXT_PUBLIC_CONVEX_URL ?? "").origin;
  } catch {
    return null;
  }
};

// A storage address ends in the file's id, a UUID. A reply is typed out a
// few characters at a time, so an address is seen half-written first: only
// the whole one is a picture.
const STORED_PATH = /^\/api\/storage\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stored(src: string): boolean {
  try {
    const url = new URL(src);
    // The origin carries the protocol: https in production, http only when
    // the Convex address itself is (a copy running on one machine).
    return url.origin === convexOrigin() && STORED_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

export function isStoredPicture(src: unknown): src is string {
  return typeof src === "string" && stored(src);
}

/**
 * An address of ours still being typed out: the start of a storage
 * address, not yet whole. The chat shows nothing for it rather than a
 * half-written link.
 */
export function isArrivingPicture(src: unknown): boolean {
  const origin = convexOrigin();
  if (typeof src !== "string" || !origin || stored(src)) return false;
  const whole = `${origin}/api/storage/`;
  return src.length > 8 && (whole.startsWith(src) || src.startsWith(whole));
}
