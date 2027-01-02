import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Metadata } from "next";
import { ImageResponse } from "next/og";
import { COLOR_CHOICES } from "@/components/panel/agent-visuals";
import type { MateFile } from "@/lib/mate-file";
import { PRODUCT_NAME, SITE_NAME, siteUrl } from "@/lib/site";
import { animalFor, mascotCharacter, type MascotCharacterId } from "../../../convex/lib/agentLooks";

// The picture a link to a shared mate or lesson unfurls with in a chat. Its
// words are a stranger's: drawn as plain text, and never sent anywhere, so
// what the one font here cannot write is left out rather than asked of
// Google, as next/og does by itself.

const SIZE = { width: 1200, height: 630 };
// Brand colours (globals.css), which a picture cannot read from there.
const NIGHT = "#10121a", BLUE = "#1676d8", MUTED = "#f0f4f9";
const WIDTH = 576;

// Each path in full, so that the build takes the file along.
const ANIMALS: Record<MascotCharacterId, () => Promise<Buffer>> = {
  penguin: () => readFile(path.join(process.cwd(), "public/images/mascot-clips/penguin/portrait-neutral.png")),
  koala: () => readFile(path.join(process.cwd(), "public/images/mascot-clips/koala/portrait-neutral.png")),
  elephant: () => readFile(path.join(process.cwd(), "public/images/mascot-clips/elephant/portrait-neutral.png")),
  "red-panda": () => readFile(path.join(process.cwd(), "public/images/mascot-clips/red-panda/portrait-neutral.png")),
};
/** How far down each goes, so that one cut off above the edge of its picture still fills the circle. */
const DROP: Record<MascotCharacterId, number> = { penguin: 0, koala: 0, elephant: 32, "red-panda": 28 };
const mark = () => readFile(path.join(process.cwd(), "public/mates-icon.png"));
const font = () => readFile(path.join(process.cwd(), "src/components/share-card/SchibstedGrotesk-Medium.ttf"));
const plain = () => readFile(path.join(process.cwd(), "public/SocialLogoSEO.png"));

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu;
/** What the font has of Latin. tests/share-card.test.mjs asks the font itself. */
export const DRAWN = /[ -~\u00a0-\u00ac\u00ae-\u017e\u0218-\u021b\u1e9e\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2039\u203a\u20ac\u2122]/u;

/** A text as it can be drawn: without emoji and odd signs, and "" when it is in letters the font does not have. */
export function drawable(text: string): string {
  const signs = [...text.normalize("NFC").replace(EMOJI, "").replace(/[\s\p{Cc}]+/gu, " ")];
  if (signs.some((sign) => !DRAWN.test(sign) && /[\p{L}\p{M}\p{N}]/u.test(sign))) return "";
  return signs.filter((sign) => DRAWN.test(sign)).join("").replace(/ +/g, " ").trim();
}

/** As much of a text as fits, ending on a whole word when it has one. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const part = text.slice(0, max), space = text[max] === " " ? max : part.lastIndexOf(" ");
  return `${(space > max / 2 ? part.slice(0, space) : part).replace(/[\s,;:.-]+$/, "")}...`;
}

const PICTURE_MAX = 5_000_000;
const typeOf = (bytes: Buffer) => (bytes.subarray(0, 4).toString("hex") === "89504e47" ? "image/png" : bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg" : null);
const inline = (bytes: Buffer, type = "image/png") => `data:${type};base64,${bytes.toString("base64")}`;

/** A mate's own picture out of this server's file storage, or null. Nothing at another address is ever asked for. */
async function stored(address: string | null): Promise<string | null> {
  const convex = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!address || !convex || !URL.canParse(address) || !URL.canParse(convex)) return null;
  const url = new URL(address);
  if (url.origin !== new URL(convex).origin || !url.pathname.startsWith("/api/storage/")) return null;
  try {
    const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (!response.ok || Number(response.headers.get("content-length")) > PICTURE_MAX) return null;
    const bytes = Buffer.from(await response.arrayBuffer()), type = typeOf(bytes);
    return type && bytes.length <= PICTURE_MAX ? inline(bytes, type) : null;
  } catch {
    return null;
  }
}

interface Face {
  src: string;
  drop: number;
}
const animal = async (id: MascotCharacterId): Promise<Face> => ({ src: inline(await ANIMALS[id]()), drop: DROP[id] });

interface Card {
  title: string;
  /** Under the title, smaller. */
  line: string;
  face: Face;
  ground: string;
}

// Cut to what fits in ordinary words; `height` holds back one of nothing but wide letters.
const held = (height: number) => ({ display: "flex", width: WIDTH, maxHeight: height, overflow: "hidden", wordBreak: "break-word" }) as const;

async function drawn({ title, line, face, ground }: Card): Promise<ArrayBuffer> {
  const size = title.length > 50 ? 50 : title.length > 24 ? 60 : 76;
  const [icon, data] = await Promise.all([mark(), font()]);
  /* eslint-disable @next/next/no-img-element -- drawn into a picture, not onto a page */
  const image = new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: NIGHT, color: "#ffffff", fontFamily: "Schibsted" }}>
        <div style={{ width: 720, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72 }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ ...held(Math.ceil(size * 4.4)), fontSize: size, lineHeight: 1.1, letterSpacing: "-0.02em" }}>{cut(title, 80)}</div>
            {line && <div style={{ ...held(130), marginTop: 24, fontSize: 32, lineHeight: 1.35, color: MUTED, opacity: 0.7 }}>{cut(line, 88)}</div>}
          </div>
          <div style={{ display: "flex", alignItems: "center" }}>
            <img src={inline(icon)} alt="" width={48} height={48} style={{ borderRadius: 11 }} />
            <div style={{ display: "flex", marginLeft: 16, fontSize: 30 }}>{PRODUCT_NAME}</div>
          </div>
        </div>
        <div style={{ width: 480, height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: ground }}>
          <div style={{ width: 360, height: 360, display: "flex", borderRadius: 180, overflow: "hidden", background: "#ffffff" }}>
            <img src={face.src} alt="" width={360} height={360} style={{ objectFit: "contain", marginTop: face.drop }} />
          </div>
        </div>
      </div>
    ),
    { ...SIZE, fonts: [{ name: "Schibsted", data, weight: 500, style: "normal" }] },
  );
  /* eslint-enable @next/next/no-img-element */
  return await image.arrayBuffer(); // drawn only now, so what goes wrong does so here
}

const answer = (body: ArrayBuffer | Buffer, cache: string) =>
  new Response(new Uint8Array(body), { headers: { "content-type": "image/png", "cache-control": cache } });

/**
 * The picture of what a link shares. One that is unknown or no longer shared
 * has the app's own, so a stopped link shows nothing of what it was.
 */
async function picture<T>(find: () => Promise<T | null>, cardOf: (shared: T) => Promise<Card>): Promise<Response> {
  try {
    const shared = await find();
    if (shared) return answer(await drawn(await cardOf(shared)), "public, max-age=60");
  } catch {
    // Not asked for, or not drawn: the plain one, and another try next time.
    return answer(await plain(), "no-store");
  }
  return answer(await plain(), "public, max-age=60");
}

async function faceOf(mate: MateFile, own: string | null): Promise<Face> {
  const src = await stored(own);
  return src ? { src, drop: 0 } : await animal(mascotCharacter(mate.face) ?? animalFor(mate.name));
}

export const matePicture = (find: () => Promise<{ mate: MateFile; picture: string | null } | null>) =>
  picture(find, async ({ mate, picture: own }) => ({
    title: drawable(mate.name) || "A mate",
    line: drawable(mate.description),
    face: await faceOf(mate, own),
    ground: (COLOR_CHOICES[mate.color] ?? COLOR_CHOICES.emerald).ink,
  }));

const stepCount = (steps: number) => `${steps} ${steps === 1 ? "step" : "steps"}`;

export const lessonPicture = (find: () => Promise<{ title: string; steps: number } | null>) =>
  picture(find, async ({ title, steps }) => ({ title: drawable(title) || "A lesson", line: stepCount(steps), face: await animal("penguin"), ground: BLUE }));

/** What a shared link says of itself to a chat it is pasted in. `mark`: another one for another picture, which chats keep by its address. */
export function shareMetadata({ kind, token, title, description, mark: seen }: { kind: "mate" | "lesson"; token: string; title: string; description: string; mark: string }): Metadata {
  const images = [{ url: `${siteUrl()}/api/${kind}/${token}/picture?v=${seen.slice(0, 12)}`, ...SIZE, type: "image/png", alt: title }];
  return {
    title,
    description,
    openGraph: { title, description, siteName: SITE_NAME, type: "website", images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}
export const lessonLine = (description: string, steps: number) => description || stepCount(steps);
