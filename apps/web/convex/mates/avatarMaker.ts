"use node";

import sharp from "sharp";
import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { internal } from "../_generated/api";
import { AVATAR_MODEL, avatarHoldUsd } from "../lib/ai/avatarModel";
import { billedCost } from "../lib/ai/billedCost";
import { AVATAR_SIZE } from "../lib/avatarStyle";

// Makes one picture of a mate's avatar (mates/avatars.ts says which): asks
// OpenRouter's Image API, fits the figure into our square, stores it, and
// hands it back with what it cost. In Node for sharp, which is installed
// beside the functions rather than bundled (convex.json).

const IMAGES_URL = "https://openrouter.ai/api/v1/images";
/** Short of the time after which the picture is given up on (avatars.ts GIVE_UP_MS). */
const TIMEOUT_MS = 4 * 60_000;
const NOT_MADE = "The picture could not be made. Try again.";
const REFUSED = "The picture maker would not make this. Try other words or pictures.";

/** The share of the square our own animals fill (0.57 to 0.67, measured on portrait-*.png). */
const FILL = 0.62;
/** The highest a figure may reach, so ears and hats keep clear of the edge. */
const TALLEST = 0.95;
/** Alpha under this is haze, not figure. */
const SEEN = 24;

/**
 * The figure cut out and set as our own animals are: on the bottom edge,
 * in the middle, filling about the same share of the square. Null when
 * there is no figure on a transparent ground.
 */
export async function fitFigure(bytes: Uint8Array): Promise<Buffer | null> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let [left, top, right, bottom, seen] = [info.width, info.height, -1, -1, 0];
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * info.channels + 3] < SEEN) continue;
      seen++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (seen === 0 || seen > 0.97 * info.width * info.height) return null;
  const [width, height] = [right - left + 1, bottom - top + 1];
  const scale = Math.min(Math.sqrt((FILL * AVATAR_SIZE * AVATAR_SIZE) / seen), AVATAR_SIZE / width, (TALLEST * AVATAR_SIZE) / height);
  const [w, h] = [width, height].map((side) => Math.max(1, Math.min(AVATAR_SIZE, Math.round(side * scale))));
  const figure = await sharp(bytes).ensureAlpha().extract({ left, top, width, height }).resize(w, h, { fit: "fill" }).png().toBuffer();
  return await sharp({ create: { width: AVATAR_SIZE, height: AVATAR_SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: figure, left: Math.floor((AVATAR_SIZE - w) / 2), top: AVATAR_SIZE - h }])
    .webp({ quality: 90 })
    .toBuffer();
}

/** A stored picture as it is sent: upright, no larger than the model looks at, and without what a camera wrote in it. */
async function sent(file: Blob): Promise<string> {
  const small = await sharp(await file.arrayBuffer()).rotate().resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
  return `data:image/webp;base64,${small.toString("base64")}`;
}

type Outcome = { bytes?: Buffer; error?: string; fault?: string; cost?: { usd: number; stated: boolean } };

async function ask(prompt: string, quality: "medium" | "high", pictures: string[]): Promise<Outcome> {
  const res = await fetch(IMAGES_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: AVATAR_MODEL,
      prompt,
      aspect_ratio: "1:1",
      quality,
      background: "transparent",
      output_format: "png",
      input_references: pictures.map((url) => ({ type: "image_url", image_url: { url } })),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let body: { data?: { b64_json?: string }[]; usage?: unknown; error?: { message?: string } | string } = {};
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    // Not JSON: the status and the text say what it was.
  }
  const picture = body.data?.find((one) => one.b64_json)?.b64_json;
  if (!res.ok || body.error || !picture) {
    const said = typeof body.error === "string" ? body.error : body.error?.message;
    return { error: res.status === 400 || res.status === 403 ? REFUSED : NOT_MADE, fault: `openrouter ${res.status}: ${said || text.slice(0, 300) || "no picture"}` };
  }
  const stated = billedCost(body.usage);
  // Made is charged, whether or not it can be kept.
  const cost = { usd: stated ?? avatarHoldUsd(quality, pictures.length), stated: stated !== undefined };
  const bytes = await fitFigure(Buffer.from(picture, "base64")).catch(() => null);
  return bytes ? { bytes, cost } : { error: NOT_MADE, fault: "no figure on a transparent ground", cost };
}

export const make = internalAction({
  args: { avatarId: v.id("mateAvatars"), slot: v.union(v.object({ draft: v.number() }), v.literal("master"), v.literal("standing"), v.literal("laptop"), v.literal("phone")), callId: v.string() },
  returns: v.null(),
  handler: async (ctx, call): Promise<null> => {
    const work = await ctx.runQuery(internal.mates.avatars.work, call);
    let outcome: Outcome = { fault: "nobody waits for it" };
    if (work) {
      try {
        const files = await Promise.all(work.files.map((id) => ctx.storage.get(id)));
        if (files.some((file) => !file)) throw new Error("a picture to send is gone");
        const theirs = await Promise.all(files.map((file) => sent(file!)));
        const style = work.style ? [work.style] : [];
        // A draft's words name the style's picture first; a state's, the character first.
        const pictures = typeof call.slot === "object" ? [...style, ...theirs] : [...theirs, ...style];
        outcome = await ask(work.prompt, work.quality, pictures);
      } catch (error) {
        outcome = { error: NOT_MADE, fault: error instanceof Error ? error.message : String(error) };
      }
    }
    if (outcome.fault) console.warn(`[avatar] ${call.callId}: ${outcome.fault}`);
    const { bytes, ...rest } = outcome;
    const storageId = bytes ? await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type: "image/webp" })) : undefined;
    await ctx.runMutation(internal.mates.avatars.made, { ...call, ...rest, ...(storageId ? { storageId } : {}) });
    return null;
  },
});
