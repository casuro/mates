// Pictures a model draws in its own reply. Some chat models put out images
// as well as text (the registry's `outputModalities`; a mate's seed marks
// them `drawsImages`). pi-ai neither asks such a model for images nor
// reads the ones it sends, so this works on the wire, from the fetch
// wrapper in ./openrouter-cost.ts: the request to such a model asks for
// both ("modalities"), and each image in the answer's stream is uploaded
// to Casuro's file storage and replaced, in the stream, by a Markdown
// image line on storage's address. pi-ai then sees ordinary text, the
// reply carries the line, and the chat draws it.
//
// Only a mate's own chat is asked: the request must carry generate_image,
// which no other agent has (the app builder runs through the same
// wrapper), and which is gone when pictures are
// switched off or the turn is narrowed.
//
// The request does not say whose reply it is, so a picture is uploaded
// and staged first (images.stage), and its row saved when the runtime
// reports the finished response with its conversation (./observer.ts
// calls claimDrawn with the generation id both sides know). One that is
// never claimed is swept from storage within the hour (images.sweepStaged).

import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "./glue";
import { MAX_PICTURE_BYTES, TURN_IMAGES, checkPicture, pictureSize } from "./image-tools";

const drawing = new Set<string>();

/** Marks the models among a seed's that put out images. */
export function noteDrawingModels(specs: readonly { id: string; drawsImages?: boolean }[]): void {
  for (const spec of specs) if (spec.drawsImages) drawing.add(spec.id);
}

/** Whether a request's model draws: its id, or a variant of it ("<id>:cheapest"). */
export const drawsImages = (model: unknown): model is string =>
  typeof model === "string" && (drawing.has(model) || drawing.has(model.replace(/:[a-z]+$/, "")));

/** Whether a request is a mate's own chat with pictures on: it carries generate_image. */
const hasPictureTool = (tools: unknown): boolean =>
  Array.isArray(tools) &&
  tools.some((tool) => (tool as { function?: { name?: unknown } } | null)?.function?.name === "generate_image");

/** Asks a drawing model for images as well as text, in a mate's own chat. True when the request was changed. */
export function askForImages(request: Record<string, unknown>): boolean {
  if (!drawsImages(request.model) || request.modalities !== undefined || !hasPictureTool(request.tools)) return false;
  request.modalities = ["image", "text"];
  return true;
}

export interface Drawn {
  storageId: string;
  url: string;
  mediaType: string;
  bytes: number;
  model: string;
  width?: number;
  height?: number;
}

/** Keeps one picture and answers where it is. */
export type DrawnStore = (picture: { bytes: Uint8Array; mediaType: string }) => Promise<{ storageId: string; url: string }>;

const storeInConvex: DrawnStore = async ({ bytes, mediaType }) => {
  const convex = convexClient();
  const uploadUrl = (await convex.mutation(anyApi.mates.images.uploadUrl, { secret: glueSecret() })) as string;
  const sent = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": mediaType }, body: new Uint8Array(bytes) });
  if (!sent.ok) throw new Error(`upload failed with HTTP ${sent.status}`);
  const { storageId } = (await sent.json()) as { storageId: string };
  const url = (await convex.mutation(anyApi.mates.images.stage, { secret: glueSecret(), storageId })) as string;
  return { storageId, url };
};

// Generation id -> the pictures drawn in it, until the runtime reports the
// response. Bounded: a response nobody claims (a turn that died) is dropped
// from here, and its staged upload is swept from storage within the hour.
const KEEP = 200;
const staged = new Map<string, Drawn[]>();

function stage(generation: string, picture: Drawn): void {
  const held = staged.get(generation);
  if (held) held.push(picture);
  else staged.set(generation, [picture]);
  while (staged.size > KEEP) staged.delete(staged.keys().next().value as string);
}

/** The pictures drawn in one generation, handed over once. */
export function takeDrawn(generation: string): Drawn[] {
  const pictures = staged.get(generation) ?? [];
  staged.delete(generation);
  return pictures;
}

const CHANNEL_MATE = /^ch:[^:]+:ag:(.+)$/;

/**
 * Saves the pictures of a finished response under the mate whose
 * conversation it was: a 1:1's id is the mate, a channel's names it.
 * Called by the observer for every response; nearly all drew nothing.
 */
export function claimDrawn(instanceId: string, generation: string): void {
  const pictures = takeDrawn(generation);
  if (pictures.length === 0) return;
  const mateId = CHANNEL_MATE.exec(instanceId)?.[1] ?? instanceId;
  for (const picture of pictures) {
    void convexClient()
      .mutation(anyApi.mates.images.save, {
        secret: glueSecret(),
        mateId,
        storageId: picture.storageId,
        prompt: "Drawn by the model in its reply",
        model: picture.model,
        mediaType: picture.mediaType,
        bytes: picture.bytes,
        ...(picture.width && picture.height ? { width: picture.width, height: picture.height } : {}),
      })
      .catch((error: unknown) => {
        console.warn(`[drawn] ${instanceId}: a picture was not recorded (${error instanceof Error ? error.message : String(error)})`);
      });
  }
}

/** A picture's bytes from what the model sent: a data URL, or an address to fetch. */
async function pictureFrom(url: string): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const data = /^data:([^;,]+);base64,(.+)$/s.exec(url);
  let picture: { bytes: Uint8Array; mediaType: string };
  if (data) {
    picture = { bytes: new Uint8Array(Buffer.from(data[2], "base64")), mediaType: data[1].toLowerCase() };
  } else {
    if (!/^https:\/\//i.test(url)) throw new Error("not a picture address");
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_PICTURE_BYTES) throw new Error("the picture is too large to keep");
    picture = { bytes: new Uint8Array(await res.arrayBuffer()), mediaType: (res.headers.get("content-type")?.split(";")[0] || "image/png").trim().toLowerCase() };
  }
  // Only a picture, of a size that is kept: nothing else is stored or served.
  checkPicture(picture);
  return picture;
}

const LOST = "(A picture was drawn here but could not be kept.)";
const TOO_MANY = `(More pictures were drawn than a reply keeps: ${TURN_IMAGES}.)`;

type Part = { content?: unknown; images?: unknown };
type Chunk = { id?: string; choices?: { delta?: Part; message?: Part }[] };

/**
 * One line of the stream. A `data:` event whose choice carries images
 * comes back with them taken out and a Markdown image line per picture
 * added to the text; every other line comes back as it was.
 */
async function rewriteLine(line: string, model: string, store: DrawnStore, seen: Map<string, string>): Promise<string> {
  if (!line.startsWith("data:") || !line.includes('"images"')) return line;
  let chunk: Chunk;
  try {
    chunk = JSON.parse(line.slice(5)) as Chunk;
  } catch {
    return line;
  }
  let changed = false;
  for (const choice of chunk.choices ?? []) {
    for (const part of [choice.delta, choice.message]) {
      if (!part || !Array.isArray(part.images)) continue;
      const lines: string[] = [];
      for (const image of part.images as { image_url?: { url?: unknown } }[]) {
        const url = image?.image_url?.url;
        if (typeof url !== "string") continue;
        // A provider may send a picture again in its closing event: once is enough.
        const key = `${url.length}:${url.slice(0, 96)}:${url.slice(-96)}`;
        if (seen.has(key)) continue;
        // A reply keeps as many pictures as a turn may make with the tool.
        if (seen.size >= TURN_IMAGES) {
          if (seen.size === TURN_IMAGES) lines.push(TOO_MANY);
          seen.set(key, "");
          continue;
        }
        try {
          const picture = await pictureFrom(url);
          const kept = await store(picture);
          seen.set(key, kept.url);
          if (chunk.id) stage(chunk.id, { ...kept, mediaType: picture.mediaType, bytes: picture.bytes.byteLength, model, ...(pictureSize(picture.bytes) ?? {}) });
          console.log(`[drawn] ${model} ${picture.mediaType} ${picture.bytes.byteLength} bytes`);
          lines.push(`![picture](${kept.url})`);
        } catch (error) {
          seen.set(key, "");
          console.warn(`[drawn] ${model}: a picture could not be kept (${error instanceof Error ? error.message : String(error)})`);
          lines.push(LOST);
        }
      }
      delete part.images;
      changed = true;
      if (lines.length === 0) continue;
      // pi-ai reads a stream's text from the delta alone.
      const delta = (choice.delta ??= {});
      delta.content = `${typeof delta.content === "string" ? delta.content : ""}\n\n${lines.join("\n\n")}\n\n`;
    }
  }
  return changed ? `data: ${JSON.stringify(chunk)}` : line;
}

/** The answer's stream with every picture in it kept and shown as a Markdown image line. */
export function keepDrawnImages(body: ReadableStream<Uint8Array>, model: string, store: DrawnStore = storeInConvex): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const seen = new Map<string, string>();
  let pending = "";
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) controller.enqueue(encoder.encode(`${await rewriteLine(line, model, store, seen)}\n`));
      },
      async flush(controller) {
        if (pending) controller.enqueue(encoder.encode(await rewriteLine(pending, model, store, seen)));
      },
    }),
  );
}
