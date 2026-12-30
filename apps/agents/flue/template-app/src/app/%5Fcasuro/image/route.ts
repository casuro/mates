import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import sharp from "sharp";
import { IMAGE_TYPES, imageFormat, parseImageRequest } from "@/casuro/image";

// GET /_casuro/image?src=/hero.png&w=640&q=75: a picture from public/,
// resized (see src/casuro/image.ts for why this is not Next.js's own
// optimizer). Reached like every other request, through the gateway and
// proxy.ts, so a private app's pictures stay private.
export const dynamic = "force-dynamic";

const PUBLIC_DIR = join(process.cwd(), "public");
// Resized pictures are kept on disk for the machine's life, so each is made once.
const CACHE_DIR = join(tmpdir(), "casuro-images");
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
// A file in public/ can change under the same name, so the browser asks
// again after a while and is told "not modified" by the ETag. Private: a
// private app's picture is not for a shared cache.
const CACHE_CONTROL = "private, max-age=14400, must-revalidate";

function refuse(status: number, reason: string) {
  return new Response(reason, { status, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
}

export async function GET(request: Request) {
  const asked = parseImageRequest(new URL(request.url).searchParams);
  if (!asked.ok) return refuse(asked.status, asked.reason);

  // The real file, after any symlink, must still be inside public/.
  let path: string;
  let source: Awaited<ReturnType<typeof stat>>;
  try {
    const root = await realpath(PUBLIC_DIR);
    path = await realpath(join(root, asked.file));
    if (!path.startsWith(root + sep)) return refuse(404, "Not found");
    source = await stat(path);
  } catch {
    return refuse(404, "Not found");
  }
  if (!source.isFile() || source.size > MAX_SOURCE_BYTES) return refuse(404, "Not found");

  const format = imageFormat(request.headers.get("accept"), asked.file);
  // Named by the file as it is now and by what was asked: a changed file is a new picture.
  const etag = `"${createHash("sha256")
    .update(`${asked.file}|${source.mtimeMs}|${source.size}|${asked.width}|${asked.quality}|${format}`)
    .digest("base64url")
    .slice(0, 32)}"`;
  const headers = {
    "content-type": IMAGE_TYPES[format],
    "cache-control": CACHE_CONTROL,
    etag,
    vary: "Accept",
    "x-content-type-options": "nosniff",
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });

  const kept = join(CACHE_DIR, `${etag.slice(1, -1)}.${format}`);
  let picture: Buffer;
  try {
    picture = await readFile(kept);
  } catch {
    try {
      // Turned the way its camera held it, and never made larger than it is.
      picture = await sharp(path).rotate().resize({ width: asked.width, withoutEnlargement: true }).toFormat(format, { quality: asked.quality }).toBuffer();
    } catch (error) {
      console.error("Could not resize", asked.file, error);
      return refuse(400, "This file is not a picture that can be resized");
    }
    // Kept for the next request; a machine that cannot write still answers.
    void (async () => {
      const partial = `${kept}.${process.pid}.${Date.now()}`;
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(partial, picture);
      await rename(partial, kept);
    })().catch(() => undefined);
  }
  return new Response(new Uint8Array(picture), { status: 200, headers });
}
