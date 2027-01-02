import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GET as lesson } from "../apps/web/src/app/api/lesson/[token]/picture/route.ts";
import { GET as mate } from "../apps/web/src/app/api/mate/[token]/picture/route.ts";
import { generateMetadata as lessonSays } from "../apps/web/src/app/lesson/[token]/page.tsx";
import { generateMetadata as mateSays } from "../apps/web/src/app/mate/[token]/page.tsx";
import { cut, DRAWN, drawable } from "../apps/web/src/components/share-card/share-card.tsx";

// The picture a shared mate's or lesson's link shows in a chat, drawn by the
// real routes over a stand-in Convex.

const WEB = join(import.meta.dir, "../apps/web"), CONVEX = "https://stand-in.convex.cloud", TOKEN = "t".repeat(43);
const ENV = { FLUE_AGENT_SECRET: "the servers own", NEXT_PUBLIC_CONVEX_URL: CONVEX, NEXT_PUBLIC_BASE_APP_URL: "https://mates.example/" };
const kept = { cwd: process.cwd(), fetch: globalThis.fetch, env: Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]])) };
const own = readFileSync(join(WEB, "public/images/mascot-clips/koala/portrait-notes.png"));
const plain = readFileSync(join(WEB, "public/SocialLogoSEO.png"));
let value, stored, asked = [];

beforeAll(() => {
  process.chdir(WEB);
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, init) => {
    const address = String(url);
    if (address === `${CONVEX}/api/query`) {
      if (value === undefined) throw new Error("no connection");
      return Response.json({ status: "success", logLines: [], value });
    }
    asked.push(address);
    if (address.startsWith(CONVEX)) return stored();
    throw new Error(`asked for ${address}`);
  };
});
afterAll(() => {
  process.chdir(kept.cwd);
  globalThis.fetch = kept.fetch;
  for (const [name, was] of Object.entries(kept.env)) if (was === undefined) delete process.env[name]; else process.env[name] = was;
});

const file = (name, description = "", more = "") => `---\ntype: mate\nname: ${JSON.stringify(name)}\n${description ? `description: ${JSON.stringify(description)}\n` : ""}face: koala\ncolor: violet\n---\n\nHelps.\n${more}`;
async function get(route, given, token = TOKEN) {
  value = given;
  asked = [];
  const response = await route(new Request("https://mates.example"), { params: Promise.resolve({ token }) });
  const bytes = Buffer.from(await response.arrayBuffer());
  expect([response.status, response.headers.get("content-type"), bytes.subarray(1, 4).toString()]).toEqual([200, "image/png", "PNG"]);
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
  return { bytes, isPlain: bytes.equals(plain), cache: response.headers.get("cache-control") };
}

test("a live link has a picture of its own, and a stopped or made-up one the app's", async () => {
  for (const [route, live] of [[mate, { text: file("Nova", "Helps with statistics.") }], [lesson, { title: "Make a list", description: "", body: "1. a\n2. b" }]]) {
    expect(await get(route, live)).toMatchObject({ isPlain: false, cache: "public, max-age=60" });
    expect(await get(route, null)).toMatchObject({ isPlain: true, cache: "public, max-age=60" });
    expect(await get(route, live, "made-up")).toMatchObject({ isPlain: true });
    expect(await get(route, undefined)).toMatchObject({ isPlain: true, cache: "no-store" });
  }
});

test("words in any script, emoji and very long ones break nothing, and go nowhere", async () => {
  for (const name of ["\u0646\u0648\u0631\u0627", "\u5c0f\u660e", "\ud83d\udc69\u200d\ud83d\udcbb", "W".repeat(40), "<b>x</b>", "e\u0301 \u202eabc", "\u0928\u094b\u0935\u093e"]) {
    expect([name, (await get(mate, { text: file(name, `${name} `.repeat(8)) })).isPlain]).toEqual([name, false]);
    expect(asked).toEqual([]);
    expect([name, (await get(lesson, { title: name, description: "", body: "1. a" })).isPlain]).toEqual([name, false]);
    expect(asked).toEqual([]);
  }
});

test("its own picture is taken from this server's storage and nowhere else", async () => {
  const text = file("Nova"), animal = (await get(mate, { text, picture: null })).bytes, at = `${CONVEX}/api/storage/one`;
  stored = () => new Response(own);
  expect((await get(mate, { text, picture: at })).bytes.equals(animal)).toBe(false);
  expect(asked).toEqual([at]);
  for (const picture of ["https://elsewhere.example/api/storage/one", "http://169.254.169.254/latest", `${CONVEX}/api/query2`, `${CONVEX}@elsewhere.example/api/storage/x`, "file:///etc/passwd", "x"]) {
    expect((await get(mate, { text, picture })).bytes.equals(animal)).toBe(true);
    expect(asked).toEqual([]);
  }
  for (const broken of [() => new Response("no", { status: 404 }), () => new Response("<svg/>"), () => { throw new Error("down"); }]) {
    stored = broken;
    expect((await get(mate, { text, picture: at })).bytes.equals(animal)).toBe(true);
  }
});

test("the font has every sign that is drawn", () => {
  const b = readFileSync(join(WEB, "src/components/share-card/SchibstedGrotesk-Medium.ttf")), has = new Set();
  const tables = Array.from({ length: b.readUInt16BE(4) }, (_, i) => 12 + i * 16);
  const map = b.readUInt32BE(tables.find((at) => b.toString("latin1", at, at + 4) === "cmap") + 8);
  for (let i = 0; i < b.readUInt16BE(map + 2); i++) {
    const at = map + b.readUInt32BE(map + 8 + i * 8);
    if (b.readUInt16BE(at) !== 4) continue;
    const count = b.readUInt16BE(at + 6) / 2;
    for (let j = 0; j < count; j++) for (let c = b.readUInt16BE(at + 16 + (count + j) * 2); c <= b.readUInt16BE(at + 14 + j * 2); c++) has.add(c);
  }
  const missing = [];
  for (let c = 32; c < 0xffff; c++) if (!(c >= 0xd800 && c < 0xe000) && DRAWN.test(String.fromCharCode(c)) && !has.has(c)) missing.push(c.toString(16));
  expect(missing).toEqual([]);
  expect(drawable("Zo\u00eb \ud83c\uddeb\ud83c\uddf7 \u2192 Br\u00fcck \ud83d\udc4d\ud83c\udffd!")).toBe("Zo\u00eb Br\u00fcck !");
  expect(drawable("Nova \u5c0f\u660e")).toBe("");
});

test("a long text ends on a whole word", () => {
  expect(cut("Plans the week", 14)).toBe("Plans the week");
  expect(cut("Plans the week, and more", 16)).toBe("Plans the week...");
  expect(cut("Plans the weekend", 9)).toBe("Plans the...");
  expect(cut("x".repeat(20), 10)).toBe(`${"x".repeat(10)}...`);
});

test("the page names the picture by its whole address, and stays out of search engines", async () => {
  const params = Promise.resolve({ token: TOKEN });
  for (const [says, live, kind, title, description] of [
    [mateSays, { text: file("Nova", "Helps with statistics."), picture: null, seen: "0123456789abcdef".repeat(4) }, "mate", "Nova", "Helps with statistics."],
    [lessonSays, { title: "Make a list", description: "", body: "1. a\n2. b" }, "lesson", "Make a list", "2 steps"],
  ]) {
    value = live;
    const said = await says({ params });
    expect(said).toMatchObject({ title, description, referrer: "no-referrer", robots: { index: false }, openGraph: { title, description }, twitter: { card: "summary_large_image" } });
    const [image] = said.openGraph.images;
    expect(image).toMatchObject({ width: 1200, height: 630, alt: title });
    expect(image.url).toMatch(new RegExp(`^https://mates\\.example/api/${kind}/${TOKEN}/picture\\?v=[0-9a-f]{12}$`));
    value = null;
    expect(await says({ params })).toEqual({ referrer: "no-referrer", robots: { index: false, follow: false } });
  }
});
