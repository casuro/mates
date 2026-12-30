// Pictures from the app's public/ folder, resized for the screen that asks
// (src/app/%5Fcasuro/image/route.ts), in place of Next.js's own optimizer.
//
// Next.js's optimizer answers /_next/image by asking this same server for
// the picture, in a request of its own that carries no gateway signature,
// and proxy.ts rightly refuses it: every next/image of a local file came
// back 403. This route reads the file from disk instead, so nothing has to
// be let through unsigned. next/image reaches it through the loader in
// ./image-loader.ts, which next.config.ts names.
//
// Everything here is pure (no Node imports): the loader runs in the browser
// too, and the rules can be tested.

export const IMAGE_ROUTE = "/_casuro/image";

// The widths a picture may be asked for: Next.js's own defaults (its
// deviceSizes and imageSizes), which are what next/image puts in a srcset.
// A fixed list, so nobody can fill the disk asking for every width there is.
export const IMAGE_WIDTHS = [16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840] as const;
export const DEFAULT_QUALITY = 75;

const RESIZABLE = /\.(png|jpe?g|webp|avif)$/i;

/**
 * Whether this src is a file of public/ this route resizes: a path on this
 * app (not another site, not a data: URL), not one of Next.js's own built
 * files, and a kind worth resizing. An SVG is already any size, and a GIF
 * may move.
 */
export function isResizable(src: string): boolean {
  return src.startsWith("/") && !src.startsWith("//") && !src.startsWith("/_next/") && RESIZABLE.test(src.split("?")[0]);
}

/** next/image's loader: where a picture of this width is fetched from. */
export function imageUrl(src: string, width: number, quality?: number): string {
  if (!isResizable(src)) return src;
  return `${IMAGE_ROUTE}?src=${encodeURIComponent(src)}&w=${width}&q=${quality ?? DEFAULT_QUALITY}`;
}

export type ImageRequest =
  | { ok: true; file: string; width: number; quality: number }
  | { ok: false; status: 400 | 404; reason: string };

/**
 * What a request to the route asks for. `file` is the picture's path inside
 * public/, safe to join to it: no "..", no hidden file, no backslash, no
 * empty segment.
 */
export function parseImageRequest(params: URLSearchParams): ImageRequest {
  const src = params.get("src") ?? "";
  if (!isResizable(src) || src.includes("?")) return { ok: false, status: 400, reason: "src must be a picture in public/" };
  const segments = src.slice(1).split("/");
  if (segments.some((s) => s === "" || s.startsWith(".") || /[\\\0]/.test(s))) {
    return { ok: false, status: 400, reason: "src is not a path in public/" };
  }
  const width = Number(params.get("w"));
  if (!(IMAGE_WIDTHS as readonly number[]).includes(width)) return { ok: false, status: 400, reason: "w is not a width next/image asks for" };
  const q = params.get("q");
  const quality = q === null ? DEFAULT_QUALITY : Number(q);
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) return { ok: false, status: 400, reason: "q must be 1 to 100" };
  return { ok: true, file: segments.join("/"), width, quality };
}

export type ImageFormat = "webp" | "jpeg" | "png";

/**
 * The format to answer in: WebP where the browser takes it (smaller for the
 * same picture), else the file's own kind, else JPEG.
 */
export function imageFormat(accept: string | null, file: string): ImageFormat {
  if (accept?.includes("image/webp")) return "webp";
  if (/\.png$/i.test(file)) return "png";
  return "jpeg";
}

export const IMAGE_TYPES: Record<ImageFormat, string> = { webp: "image/webp", jpeg: "image/jpeg", png: "image/png" };
