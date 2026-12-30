// A mate's generate_image: a picture from a description, made through
// OpenRouter's Image API with the key the host already holds, kept in
// Casuro's file storage and shown in the reply as a Markdown image.
// Each picture is gated on the
// owner's credits before it is made and is a row on the cost ledger after.

import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import { creditsOf } from "./credits";
import { billedCost, type OpenRouterUsageCost } from "./billed-cost";

const IMAGES_URL = "https://openrouter.ai/api/v1/images";

/** The model pictures are made with unless the organization chose one or MATE_IMAGE_MODEL names another. */
export const DEFAULT_IMAGE_MODEL = "google/gemini-3.1-flash-image";

/**
 * The most one picture is taken to cost, in USD: what the spend gate holds
 * before the call. The default model's picture is $0.07 to $0.08; this
 * leaves room for a dearer model an admin chose.
 */
export const MAX_IMAGE_USD = 0.25;

/**
 * The hold in use: MATE_IMAGE_MAX_USD when the host sets one (for an
 * organization on a model whose pictures cost more than the default
 * hold), else MAX_IMAGE_USD. A picture that costs more than its hold is
 * still charged what it cost; the host's log says so.
 */
export function maxImageUsd(): number {
  const named = Number(process.env.MATE_IMAGE_MAX_USD);
  return Number.isFinite(named) && named > 0 ? named : MAX_IMAGE_USD;
}

/** What a kept picture may be. Anything else a provider sends is not stored or served. */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** The largest picture kept, in bytes. */
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;

/** Throws unless these bytes are a picture of a kind and size that is kept. */
export function checkPicture(picture: { bytes: Uint8Array; mediaType: string }): void {
  if (!(PICTURE_TYPES as readonly string[]).includes(picture.mediaType))
    throw new ImageError(`not a picture that can be kept (${picture.mediaType})`);
  if (picture.bytes.byteLength > MAX_PICTURE_BYTES)
    throw new ImageError(`the picture is too large to keep (${Math.round(picture.bytes.byteLength / 1024 / 1024)} MB)`);
}

/** Pictures one turn may make. */
export const TURN_IMAGES = 4;

/** A slow model takes a minute and a half (OpenRouter's own example: 94 s). */
const TIMEOUT_MS = 180_000;

/** Shapes every model on the shortlist accepts (checked on /images/models/<id>/endpoints, 2026-11-20). */
export const ASPECT_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"] as const;

const MAX_REFERENCES = 3;

/**
 * The model in use, or null when pictures are switched off
 * (MATE_IMAGE_MODEL=off, or no OpenRouter key). `chosen` is the one the
 * organization's admin picked on Settings > Models; it comes before the
 * host's MATE_IMAGE_MODEL, which comes before the default.
 */
export function imageModel(chosen?: string): string | null {
  const named = process.env.MATE_IMAGE_MODEL?.trim();
  if (named?.toLowerCase() === "off") return null;
  if (!process.env.OPENROUTER_API_KEY) return null;
  return chosen || named || DEFAULT_IMAGE_MODEL;
}

/**
 * A picture's size in pixels, read from the start of its bytes (PNG, GIF,
 * JPEG, WebP), or null when it cannot be told. Kept with the picture so a
 * reply can hold its exact shape before it has loaded.
 */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | null {
  const b = bytes;
  const be16 = (at: number) => (b[at] << 8) | b[at + 1];
  const le16 = (at: number) => b[at] | (b[at + 1] << 8);
  const le24 = (at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
  const be32 = (at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  const tag = (at: number, text: string) => [...text].every((char, i) => b[at + i] === char.charCodeAt(0));
  const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (b.length >= 24 && b[0] === 0x89 && tag(1, "PNG")) return sized(be32(16), be32(20));
  if (b.length >= 10 && tag(0, "GIF")) return sized(le16(6), le16(8));
  if (b.length >= 30 && tag(0, "RIFF") && tag(8, "WEBP")) {
    if (tag(12, "VP8X")) return sized(1 + le24(24), 1 + le24(27));
    if (tag(12, "VP8L")) return sized(1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)));
    if (tag(12, "VP8 ")) return sized(le16(26) & 0x3fff, le16(28) & 0x3fff);
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: walk the segments to the frame header, which carries the size.
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) {
        at++;
        continue;
      }
      const marker = b[at + 1];
      if (marker === 0xff) {
        at++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sized(be16(at + 7), be16(at + 5));
      // Markers with no length: restarts, start and end of image.
      if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) {
        at += 2;
        continue;
      }
      at += 2 + be16(at + 2);
    }
  }
  return null;
}

export class ImageError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ImageError";
  }
}

export interface GeneratedImage {
  bytes: Uint8Array;
  mediaType: string;
  model: string;
  /** USD, as OpenRouter states it in the answer; absent when it does not. */
  costUsd?: number;
}

/**
 * One picture from OpenRouter's Image API. An error OpenRouter answers
 * with (the error carries its HTTP status) costs nothing. A call that is
 * stopped, times out or loses its connection has no answer to go by: the
 * provider may still have made and billed the picture.
 */
export async function generateImage(
  prompt: string,
  options: { model: string; aspectRatio?: string; references?: string[]; signal?: AbortSignal },
): Promise<GeneratedImage> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new ImageError("OPENROUTER_API_KEY is not configured");
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(IMAGES_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: options.model,
        prompt,
        ...(options.aspectRatio ? { aspect_ratio: options.aspectRatio } : {}),
        ...(options.references?.length
          ? { input_references: options.references.map((url) => ({ type: "image_url", image_url: { url } })) }
          : {}),
      }),
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch (error) {
    if (timeout.aborted) throw new ImageError(`no picture after ${TIMEOUT_MS / 1000} seconds`);
    throw new ImageError(error instanceof Error ? error.message : String(error));
  }
  const text = await res.text();
  let body: {
    data?: { b64_json?: string; media_type?: string }[];
    usage?: OpenRouterUsageCost;
    error?: { message?: string } | string;
  } = {};
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    // Not JSON: the status and the text below say what it was.
  }
  if (!res.ok || body.error) {
    const said = typeof body.error === "string" ? body.error : body.error?.message;
    throw new ImageError(said || text.slice(0, 300) || `HTTP ${res.status}`, res.status);
  }
  const first = body.data?.find((image) => image.b64_json);
  if (!first?.b64_json) throw new ImageError("the answer carried no picture", res.status);
  return {
    bytes: new Uint8Array(Buffer.from(first.b64_json, "base64")),
    mediaType: first.media_type || "image/png",
    model: options.model,
    ...(billedCost(body.usage) !== undefined ? { costUsd: billedCost(body.usage) } : {}),
  };
}

/** A picture model a mate may be asked for by name. */
export interface PictureModel {
  id: string;
  label: string;
}

/** The allowed model that was meant: by its id, else by its name, whatever the case. */
export function pickModel(allowed: readonly PictureModel[], asked: string): PictureModel | undefined {
  const wanted = asked.trim().toLowerCase();
  return allowed.find((m) => m.id.toLowerCase() === wanted) ?? allowed.find((m) => m.label.toLowerCase() === wanted);
}

/** One picture, for the cost ledger. */
export interface ImageCall {
  provider: "openrouter";
  siteKey: "mates.generate_image";
  model: string;
  unit: "images";
  quantity: number;
  /** The ledger row's key: the spend gate opened the row under it. */
  callId: string;
  /** OpenRouter's own figure, or the hold when it stated none (then not `costIsProviderReported`). */
  costUsd?: number;
  costIsProviderReported?: boolean;
  error?: string;
}

/** Whether a picture may be made: null, or the reason it may not. */
export type ImageGate = (call: { callId: string; siteKey: ImageCall["siteKey"]; model: string; maxCostUsd: number }) => Promise<string | null>;

/** Keeps a picture and answers the address it is shown from. `width` and `height` are its size, when it can be read. */
export type ImageStore = (image: { bytes: Uint8Array; mediaType: string; prompt: string; model: string; width?: number; height?: number }) => Promise<string>;

/** For an agent that keeps its pictures somewhere other than its reply. */
export interface PictureKept {
  /** In the tool's description, in place of "answers with a Markdown image line...". */
  where: string;
  /** The tool's answer once the picture is kept at `address` (what `store` returned). */
  answer: (picture: { address: string; spent: string }) => string;
}

/** What is left of a turn's pictures. */
export interface ImageBudget {
  take(): boolean;
  reset(): void;
}

export function imageBudget(limit: number = TURN_IMAGES): ImageBudget {
  let made = 0;
  return {
    take: () => (made < limit ? (made++, true) : false),
    reset() {
      made = 0;
    },
  };
}

/** The picture's alt text: the description on one line, with nothing that would end the Markdown early. */
export const altText = (prompt: string) => {
  const flat = prompt.replace(/[[\]()\n\r]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
};

const errorText = (error: unknown) =>
  error instanceof ImageError
    ? `openrouter${error.status ? ` ${error.status}` : ""}: ${error.message}`
    : error instanceof Error
      ? error.message
      : String(error);

/**
 * The picture tool, when pictures are on. `gate` is asked before each
 * picture and its refusal goes to the model as is; `store` keeps the
 * picture; `record` is told what each call cost, failed ones too; `budget`
 * bounds a turn's pictures; `chosen` answers the organization's picture
 * model at the moment of a call, so a change needs no new tool list;
 * `models` answers the ones the mate may be asked for by name, which are
 * the ones the organization's admin allows and no others. `kept` is for an
 * agent whose pictures are not shown in its reply (the app builder keeps
 * them as files of the app): what the tool says of itself, and what it
 * answers once a picture is kept.
 */
export function imageTools({ gate, store, record, budget, chosen, models, kept }: { gate: ImageGate; store: ImageStore; record: (call: ImageCall) => void; budget?: ImageBudget; chosen?: () => string | undefined; models?: () => PictureModel[] | undefined; kept?: PictureKept }) {
  if (!imageModel()) return [];
  return [
    defineTool({
      name: "generate_image",
      description:
        // The default hold is named: the description must not change with the host's settings mid-conversation.
        `Make a picture from a description: an illustration, a logo idea, a mock-up, a diagram-like graphic, a photo-like scene. It takes ten seconds to a minute and a half, ${kept ? kept.where : "with your computer off, and answers with a Markdown image line to put in your reply, which is how your owner sees it"}. Describe the picture fully in prompt: the subject, the setting, the style (photo, flat illustration, watercolor, 3D render), the colors and mood, and any words that must appear in it, in quotes. aspectRatio shapes it (${ASPECT_RATIOS.join(", ")}; square when left out). To change an earlier picture, or work from one found on the web, give its address in references (up to ${MAX_REFERENCES}) and say in prompt what to change and what to keep. model makes it with a particular picture model, by the id your instructions list; leave it out unless your owner asks for a model or to compare models. Each picture is metered (up to ${creditsOf(MAX_IMAGE_USD)} credits, usually under ${creditsOf(0.1)}), at most ${TURN_IMAGES} a turn. Not for charts of real numbers or anything that must be exact: build those on your computer.`,
      input: v.object({
        prompt: v.pipe(v.string(), v.minLength(3), v.maxLength(4000)),
        aspectRatio: v.optional(v.picklist(ASPECT_RATIOS)),
        references: v.optional(v.pipe(v.array(v.pipe(v.string(), v.regex(/^https:\/\/\S+$/i, "an https address"))), v.maxLength(MAX_REFERENCES))),
        model: v.optional(v.pipe(v.string(), v.maxLength(120))),
      }),
      async run({ data: { prompt, aspectRatio, references, model: asked }, signal }) {
        const usual = imageModel(chosen?.());
        if (!usual) return { output: "Pictures are switched off. Tell your owner." };
        // A model asked for by name must be one the admin allows; nothing is made or spent otherwise.
        let model = usual;
        if (asked?.trim()) {
          const allowed = models?.() ?? [];
          const found = pickModel(allowed, asked);
          if (!found) {
            return {
              output: `Not made: "${asked.trim()}" is not a picture model you can use. ${allowed.length > 0 ? `You can use: ${allowed.map((m) => `${m.label} (${m.id})`).join(", ")}.` : "Only the usual one is available."} An admin turns picture models on under Settings > Models. Leave model out for the usual one.`,
            };
          }
          model = found.id;
        }
        if (budget && !budget.take()) {
          return { output: `No pictures left this turn (${TURN_IMAGES} a turn). Show what you made, and offer more in your next reply.` };
        }
        const callId = crypto.randomUUID();
        const base = { provider: "openrouter", siteKey: "mates.generate_image", model, unit: "images", callId } as const;
        const held = maxImageUsd();
        let refusal: string | null;
        try {
          refusal = await gate({ callId, siteKey: base.siteKey, model, maxCostUsd: held });
        } catch (error) {
          refusal = `Could not check your organization's credits (${error instanceof Error ? error.message : String(error)})`;
        }
        if (refusal) return { output: `Not made: ${refusal} Tell your owner.` };

        const started = Date.now();
        let image: GeneratedImage;
        try {
          image = await generateImage(prompt, { model, aspectRatio, references, signal });
        } catch (error) {
          // OpenRouter answered with an error: nothing was made. No answer
          // at all (stopped, timed out, connection lost): it may have been.
          const answered = error instanceof ImageError && error.status !== undefined;
          const said = answered ? errorText(error) : `${errorText(error)} (no answer: the provider may still have billed it)`;
          console.log(`[image] ${model} ${Date.now() - started}ms error ${said}`);
          record({ ...base, quantity: 0, error: said });
          throw new Error(`The picture could not be made (${errorText(error)}). No credits were charged. Say so; try once more with a simpler description only if the error reads like a passing one.`, { cause: error });
        }
        // Made, so billed: the row is settled whether or not it can be kept.
        // A picture OpenRouter put no cost on is charged at its hold, as an
        // estimate, so it is never free and counts toward the day.
        const stated = image.costUsd !== undefined;
        const costUsd = image.costUsd ?? held;
        record({ ...base, quantity: 1, costUsd, ...(stated ? { costIsProviderReported: true } : {}) });
        console.log(`[image] ${model} ${Date.now() - started}ms ${image.mediaType} ${image.bytes.byteLength} bytes $${costUsd.toFixed(3)}${stated ? "" : " (no cost stated: the hold)"}`);
        if (costUsd > held) console.warn(`[image] ${model} cost $${costUsd.toFixed(3)}, more than the $${held.toFixed(2)} held: raise MATE_IMAGE_MAX_USD`);
        let url: string;
        try {
          checkPicture(image);
          url = await store({ bytes: image.bytes, mediaType: image.mediaType, prompt, model, ...(pictureSize(image.bytes) ?? {}) });
        } catch (error) {
          throw new Error(`The picture was made but could not be saved (${error instanceof Error ? error.message : String(error)}), so there is nothing to show. Say so, and that it was charged; do not make it again unless your owner asks.`, { cause: error });
        }
        const spent = ` It cost ${stated ? "" : "about "}${creditsOf(costUsd)} credits.`;
        if (kept) return { output: kept.answer({ address: url, spent }) };
        return {
          output: `The picture is made.${spent} Your owner sees it only if you put this line in your reply, exactly as it is, on a line of its own:\n\n![${altText(prompt)}](${url})\n\nYou cannot see it yourself: do not describe details you did not ask for. To change it, call generate_image again with this address in references.`,
        };
      },
    }),
  ];
}
