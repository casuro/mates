import { afterEach, expect, spyOn, test } from "bun:test";
import {
  DEFAULT_IMAGE_MODEL,
  ImageError,
  MAX_IMAGE_USD,
  TURN_IMAGES,
  altText,
  generateImage,
  imageBudget,
  imageModel,
  imageTools,
  maxImageUsd,
  pictureSize,
} from "../apps/agents/flue/src/image-tools.ts";
import { stepTitle } from "../apps/agents/flue/src/channels/slack.ts";
import { toSlackMrkdwn } from "../apps/agents/flue/src/channels/slack-format.ts";
import { toTelegramHtml } from "../apps/agents/flue/src/channels/telegram-format.ts";
import { creditsOf } from "../apps/agents/flue/src/credits.ts";
import { IMAGE_DAILY_CREDITS, MICROS_PER_CREDIT } from "../apps/web/convex/billing/credits.ts";
import { isArrivingPicture, isStoredPicture } from "../apps/web/src/lib/stored-picture.ts";
import { askForImages, drawsImages, keepDrawnImages, noteDrawingModels, takeDrawn } from "../apps/agents/flue/src/drawn-images.ts";
import { toModelSpec } from "../apps/web/convex/lib/ai/dynamicModels.ts";

// Product events (analytics/events.ts) are scheduled beside the work; these tests do not read them.
const scheduler = { runAfter: async () => {}, runAt: async () => {} };

// A mate's generate_image: a picture through OpenRouter's Image API, gated
// on credits before it is made, recorded on the ledger after, kept in file
// storage and shown as a Markdown image line.

const realFetch = globalThis.fetch;
const env = { key: process.env.OPENROUTER_API_KEY, model: process.env.MATE_IMAGE_MODEL, max: process.env.MATE_IMAGE_MAX_USD };
// The chat draws pictures from this deployment's storage only (lib/stored-picture.ts).
process.env.NEXT_PUBLIC_CONVEX_URL = "https://happy-otter-123.convex.cloud";

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [name, value] of [["OPENROUTER_API_KEY", env.key], ["MATE_IMAGE_MODEL", env.model], ["MATE_IMAGE_MAX_USD", env.max]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const quiet = () => spyOn(console, "log").mockImplementation(() => {});
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PNG = Buffer.from("not really a png").toString("base64");
const STORED = "https://happy-otter-123.convex.cloud/api/storage/9f1c0c7e-0000-4000-8000-000000000000";

/** An OpenRouter that answers each picture request with `answer`. */
function openrouter(answer) {
  const seen = [];
  globalThis.fetch = async (input, init) => {
    seen.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization"), body: JSON.parse(init.body) });
    return typeof answer === "function" ? answer() : answer;
  };
  return seen;
}

function on(model) {
  process.env.OPENROUTER_API_KEY = "or-test";
  if (model === undefined) delete process.env.MATE_IMAGE_MODEL;
  else process.env.MATE_IMAGE_MODEL = model;
}

test("pictures follow the OpenRouter key, and MATE_IMAGE_MODEL names another model or switches them off", () => {
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.MATE_IMAGE_MODEL;
  expect(imageModel()).toBeNull();
  expect(imageTools({ gate: async () => null, store: async () => STORED, record: () => {} })).toEqual([]);
  on();
  expect(imageModel()).toBe(DEFAULT_IMAGE_MODEL);
  on("openai/gpt-image-2");
  expect(imageModel()).toBe("openai/gpt-image-2");
  // The account's first picture model comes before the host's, and "off" before both.
  expect(imageModel("black-forest-labs/flux.2-pro")).toBe("black-forest-labs/flux.2-pro");
  on("off");
  expect(imageModel()).toBeNull();
  expect(imageModel("black-forest-labs/flux.2-pro")).toBeNull();
});

test("generate_image uses the account's first picture model as it stands when the picture is asked for", async () => {
  on();
  const log = quiet();
  let chosen;
  const asked = [];
  const calls = [];
  const [tool] = imageTools({ gate: async (call) => (asked.push(call), null), store: async () => STORED, record: (call) => calls.push(call), chosen: () => chosen });
  const seen = openrouter(() => json(200, { data: [{ b64_json: PNG }] }));
  await tool.run({ data: { prompt: "a cat" } });
  chosen = "openai/gpt-image-2";
  await tool.run({ data: { prompt: "a cat" } });
  expect(seen.map((request) => request.body.model)).toEqual([DEFAULT_IMAGE_MODEL, "openai/gpt-image-2"]);
  expect(asked.map((call) => call.model)).toEqual([DEFAULT_IMAGE_MODEL, "openai/gpt-image-2"]);
  expect(calls.map((call) => call.model)).toEqual([DEFAULT_IMAGE_MODEL, "openai/gpt-image-2"]);
  log.mockRestore();
});

test("an agent that keeps its pictures elsewhere says where, and answers with that address", async () => {
  on();
  const log = spyOn(console, "log").mockImplementation(() => {});
  const [tool] = imageTools({
    gate: async () => null,
    store: async () => "/generated/cat-ab12cd.png",
    record: () => {},
    kept: { where: "and saves it in the project", answer: ({ address, spent }) => `Saved at ${address}.${spent}` },
  });
  expect(tool.description).toContain("and saves it in the project");
  expect(tool.description).not.toContain("Markdown image line");
  openrouter(() => json(200, { data: [{ b64_json: PNG }], usage: { cost: 0.05 } }));
  const { output } = await tool.run({ data: { prompt: "a cat" } });
  expect(output).toBe(`Saved at /generated/cat-ab12cd.png. It cost ${creditsOf(0.05)} credits.`);
  log.mockRestore();
});

test("a mate can be asked for a particular picture model, by id or by name, and only one the admin allows", async () => {
  on();
  const log = quiet();
  const allowed = [
    { id: DEFAULT_IMAGE_MODEL, label: "Nano Banana 2" },
    { id: "openai/gpt-5-image", label: "GPT-5 Image" },
  ];
  const asked = [];
  const calls = [];
  const [tool] = imageTools({ gate: async (call) => (asked.push(call), null), store: async () => STORED, record: (call) => calls.push(call), models: () => allowed });
  const seen = openrouter(() => json(200, { data: [{ b64_json: PNG }], usage: { cost: 0.12 } }));

  await tool.run({ data: { prompt: "a cat", model: "openai/gpt-5-image" } });
  await tool.run({ data: { prompt: "a cat", model: "gpt-5 image" } });
  await tool.run({ data: { prompt: "a cat" } });
  expect(seen.map((request) => request.body.model)).toEqual(["openai/gpt-5-image", "openai/gpt-5-image", DEFAULT_IMAGE_MODEL]);
  // The gate and the ledger are told the model that ran.
  expect(asked.map((call) => call.model)).toEqual(["openai/gpt-5-image", "openai/gpt-5-image", DEFAULT_IMAGE_MODEL]);
  expect(calls.map((call) => call.model)).toEqual(["openai/gpt-5-image", "openai/gpt-5-image", DEFAULT_IMAGE_MODEL]);

  // One that is not allowed: nothing is asked, made or spent, and the mate is told what it can use.
  const refused = await tool.run({ data: { prompt: "a cat", model: "black-forest-labs/flux.2-pro" } });
  expect(refused.output).toBe(
    `Not made: "black-forest-labs/flux.2-pro" is not a picture model you can use. You can use: Nano Banana 2 (${DEFAULT_IMAGE_MODEL}), GPT-5 Image (openai/gpt-5-image). An admin turns picture models on under Settings > Models. Leave model out for the usual one.`,
  );
  expect(seen).toHaveLength(3);
  expect(asked).toHaveLength(3);
  log.mockRestore();
});

test("a picture is asked of the Image API with its shape and references, and comes back as bytes with the stated cost", async () => {
  on();
  const seen = openrouter(json(200, { data: [{ b64_json: PNG, media_type: "image/webp" }], usage: { cost: 0.067 } }));
  const image = await generateImage("a red panda", { model: DEFAULT_IMAGE_MODEL, aspectRatio: "16:9", references: [STORED] });
  expect(seen).toEqual([
    {
      url: "https://openrouter.ai/api/v1/images",
      auth: "Bearer or-test",
      body: {
        model: DEFAULT_IMAGE_MODEL,
        prompt: "a red panda",
        aspect_ratio: "16:9",
        input_references: [{ type: "image_url", image_url: { url: STORED } }],
      },
    },
  ]);
  expect(Buffer.from(image.bytes).toString()).toBe("not really a png");
  expect(image).toMatchObject({ mediaType: "image/webp", model: DEFAULT_IMAGE_MODEL, costUsd: 0.067 });

  // No shape, no references: neither field is sent; no stated cost: none is claimed.
  const bare = openrouter(json(200, { data: [{ b64_json: PNG }] }));
  const plain = await generateImage("a red panda", { model: DEFAULT_IMAGE_MODEL });
  expect(bare[0].body).toEqual({ model: DEFAULT_IMAGE_MODEL, prompt: "a red panda" });
  expect(plain.mediaType).toBe("image/png");
  expect(plain.costUsd).toBeUndefined();
});

test("anything but a finished picture is an error that says what OpenRouter said", async () => {
  on();
  openrouter(json(502, { error: { message: "Generation failed" } }));
  const failed = await generateImage("x y z", { model: DEFAULT_IMAGE_MODEL }).catch((error) => error);
  expect(failed).toBeInstanceOf(ImageError);
  expect(failed).toMatchObject({ status: 502, message: "Generation failed" });

  openrouter(json(200, { data: [] }));
  await expect(generateImage("x y z", { model: DEFAULT_IMAGE_MODEL })).rejects.toThrow("the answer carried no picture");
});

test("generate_image asks the gate first, says a refusal and makes nothing; a picture is recorded, kept, and answered as a Markdown line", async () => {
  on();
  const log = quiet();
  const calls = [];
  const asked = [];
  const kept = [];
  let refusal = "Your organization has used today's picture allowance.";
  const [tool] = imageTools({
    gate: async (call) => (asked.push(call), refusal),
    store: async (image) => (kept.push(image), STORED),
    record: (call) => calls.push(call),
  });
  expect(tool.name).toBe("generate_image");
  const seen = openrouter(json(200, { data: [{ b64_json: PNG, media_type: "image/png" }], usage: { cost: 0.067 } }));
  const prompt = "A lighthouse at dusk [wide], flat illustration\nwith the words \"Hello\"";

  const refused = await tool.run({ data: { prompt } });
  expect(refused.output).toBe("Not made: Your organization has used today's picture allowance. Tell your owner.");
  expect(seen).toHaveLength(0);
  expect(asked[0]).toEqual({ callId: expect.any(String), siteKey: "mates.generate_image", model: DEFAULT_IMAGE_MODEL, maxCostUsd: MAX_IMAGE_USD });

  refusal = null;
  const done = await tool.run({ data: { prompt, aspectRatio: "3:2" } });
  expect(seen[0].body).toEqual({ model: DEFAULT_IMAGE_MODEL, prompt, aspect_ratio: "3:2" });
  // "not really a png" has no size to read, so none is passed.
  expect(kept).toEqual([{ bytes: expect.any(Uint8Array), mediaType: "image/png", prompt, model: DEFAULT_IMAGE_MODEL }]);
  expect(done.output).toContain(`It cost ${creditsOf(0.067)} credits.`);
  expect(done.output).toContain(`\n\n![A lighthouse at dusk wide , flat illustration with the words "Hello"](${STORED})\n\n`);
  expect(calls).toEqual([
    { provider: "openrouter", siteKey: "mates.generate_image", model: DEFAULT_IMAGE_MODEL, unit: "images", callId: asked[1].callId, quantity: 1, costUsd: 0.067, costIsProviderReported: true },
  ]);
  log.mockRestore();
});

test("a picture that fails is recorded as failed and charged nothing; one that cannot be kept is still charged", async () => {
  on();
  const log = quiet();
  const calls = [];
  let store = async () => STORED;
  const [tool] = imageTools({ gate: async () => null, store: (image) => store(image), record: (call) => calls.push(call) });

  openrouter(json(502, { error: { message: "Generation failed" } }));
  await expect(tool.run({ data: { prompt: "a cat" } })).rejects.toThrow("The picture could not be made (openrouter 502: Generation failed). No credits were charged.");
  expect(calls).toEqual([expect.objectContaining({ quantity: 0, error: "openrouter 502: Generation failed" })]);
  expect(calls[0].costUsd).toBeUndefined();

  // No answer at all (the connection dropped, the turn was stopped): the
  // ledger row says the provider may have billed it.
  calls.length = 0;
  openrouter(() => {
    throw new Error("socket hang up");
  });
  await expect(tool.run({ data: { prompt: "a cat" } })).rejects.toThrow("The picture could not be made (openrouter: socket hang up). No credits were charged.");
  expect(calls).toEqual([expect.objectContaining({ quantity: 0, error: "openrouter: socket hang up (no answer: the provider may still have billed it)" })]);

  // Not a picture (whatever the provider calls it): charged, never stored.
  calls.length = 0;
  const kept = [];
  store = async (image) => (kept.push(image), STORED);
  openrouter(json(200, { data: [{ b64_json: PNG, media_type: "text/html" }], usage: { cost: 0.04 } }));
  await expect(tool.run({ data: { prompt: "a cat" } })).rejects.toThrow("was made but could not be saved (not a picture that can be kept (text/html))");
  expect(kept).toEqual([]);
  expect(calls).toEqual([expect.objectContaining({ quantity: 1, costUsd: 0.04 })]);

  calls.length = 0;
  openrouter(json(200, { data: [{ b64_json: PNG }], usage: { cost: 0.04 } }));
  store = async () => {
    throw new Error("upload failed with HTTP 500");
  };
  await expect(tool.run({ data: { prompt: "a cat" } })).rejects.toThrow("was made but could not be saved (upload failed with HTTP 500)");
  expect(calls).toEqual([expect.objectContaining({ quantity: 1, costUsd: 0.04, costIsProviderReported: true })]);
  log.mockRestore();
});

test("a picture OpenRouter puts no cost on is charged at its hold, as an estimate; the host can raise the hold", async () => {
  on();
  const log = quiet();
  const calls = [];
  const asked = [];
  const [tool] = imageTools({ gate: async (call) => (asked.push(call), null), store: async () => STORED, record: (call) => calls.push(call) });
  openrouter(() => json(200, { data: [{ b64_json: PNG }] }));
  const done = await tool.run({ data: { prompt: "a cat" } });
  expect(calls).toEqual([expect.objectContaining({ quantity: 1, costUsd: MAX_IMAGE_USD })]);
  expect("costIsProviderReported" in calls[0]).toBe(false);
  expect(done.output).toContain(`It cost about ${creditsOf(0.25)} credits.`);

  process.env.MATE_IMAGE_MAX_USD = "0.6";
  expect(maxImageUsd()).toBe(0.6);
  await tool.run({ data: { prompt: "a cat" } });
  expect(asked.map((call) => call.maxCostUsd)).toEqual([MAX_IMAGE_USD, 0.6]);
  expect(calls[1].costUsd).toBe(0.6);
  process.env.MATE_IMAGE_MAX_USD = "nonsense";
  expect(maxImageUsd()).toBe(MAX_IMAGE_USD);
  log.mockRestore();
});

test("a turn makes a few pictures and no more, until the next one", async () => {
  on();
  const log = quiet();
  const budget = imageBudget();
  const asked = [];
  const [tool] = imageTools({ gate: async (call) => (asked.push(call), null), store: async () => STORED, record: () => {}, budget });
  const seen = openrouter(() => json(200, { data: [{ b64_json: PNG }] }));
  for (let i = 0; i < TURN_IMAGES; i++) expect((await tool.run({ data: { prompt: "a cat" } })).output).toContain("The picture is made.");
  const over = await tool.run({ data: { prompt: "a cat" } });
  expect(over.output).toBe(`No pictures left this turn (${TURN_IMAGES} a turn). Show what you made, and offer more in your next reply.`);
  expect(seen).toHaveLength(TURN_IMAGES);
  expect(asked).toHaveLength(TURN_IMAGES);
  budget.reset();
  expect((await tool.run({ data: { prompt: "a cat" } })).output).toContain("The picture is made.");
  log.mockRestore();
});

test("a picture's size is read from the start of its bytes", () => {
  const bytes = (...parts) => new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part)));
  const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const le16 = (n) => [n & 255, (n >> 8) & 255];
  const le24 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
  const pad = (n) => Array(n).fill(0);

  expect(pictureSize(bytes([0x89], "PNG", [13, 10, 26, 10], be32(13), "IHDR", be32(1344), be32(768), pad(8)))).toEqual({ width: 1344, height: 768 });
  expect(pictureSize(bytes("GIF89a", le16(640), le16(480), pad(4)))).toEqual({ width: 640, height: 480 });
  // JPEG: an APP0 segment, then the frame header with height before width.
  expect(pictureSize(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, 3, 0, 4, 0, 0, 3], pad(12)))).toEqual({ width: 1024, height: 768 });
  expect(pictureSize(bytes("RIFF", pad(4), "WEBP", "VP8X", pad(4), pad(4), le24(1919), le24(1079)))).toEqual({ width: 1920, height: 1080 });
  expect(pictureSize(bytes("RIFF", pad(4), "WEBP", "VP8 ", pad(10), le16(800), le16(600)))).toEqual({ width: 800, height: 600 });
  // Not a picture, or cut short: no size, and nothing thrown.
  expect(pictureSize(bytes("not really a png"))).toBeNull();
  expect(pictureSize(new Uint8Array(3))).toBeNull();
});

test("alt text is one line that cannot end the Markdown early", () => {
  expect(altText("a [b](c)\n d")).toBe("a b c d");
  expect(altText("x".repeat(200))).toHaveLength(80);
});

test("Slack titles the step, and Slack and Telegram get a picture as its link", () => {
  expect(stepTitle("generate_image")).toBe("Making a picture");
  expect(toSlackMrkdwn(`Here it is:\n\n![A lighthouse](${STORED})`)).toBe(`Here it is:\n\n<${STORED}|A lighthouse>`);
  expect(toTelegramHtml(`![A lighthouse & a boat](${STORED})`)).toBe(`<a href="${STORED}">A lighthouse &amp; a boat</a>`);
  // A plain link is still left as it was.
  expect(toTelegramHtml("[Reuters](https://reuters.com/a)")).toBe("[Reuters](https://reuters.com/a)");
});

test("a reply's pages and its pictures are told apart: a picture is a source of its own kind, never a link", async () => {
  const { citationsIn, picturesIn } = await import("../apps/web/src/components/mates/citations.tsx");
  const reply = `Here it is:\n\n![A lighthouse](${STORED})\n\nSee [Reuters](https://reuters.com/a) and ![elsewhere](https://evil.example/x.png).`;
  expect(citationsIn(reply)).toEqual([{ url: "https://reuters.com/a", label: "Reuters" }]);
  // Only a picture from our own storage counts, once.
  expect(picturesIn(`${reply}\n\n![again](${STORED})`)).toEqual([{ url: STORED, alt: "A lighthouse" }]);
});

test("the chat holds a place for a picture from the moment it is asked for until the reply shows it", async () => {
  const { pendingPictures } = await import("../apps/web/src/components/mates/pending-pictures.ts");
  const tool = (state, extra = {}) => ({ type: "dynamic-tool", toolName: "generate_image", toolCallId: "call-1", state, input: { prompt: "a lighthouse", aspectRatio: "16:9" }, ...extra });
  const turn = (...parts) => [{ role: "user", parts: [{ type: "text", text: "a picture please" }] }, { role: "assistant", parts }];
  const made = { output: `The picture is made.\n\n![a lighthouse](${STORED})\n\nYou cannot see it yourself.` };

  // Being made: its description and shape are known already.
  expect(pendingPictures(turn(tool("input-available")))).toEqual([{ id: "call-1", prompt: "a lighthouse", aspectRatio: "16:9", stage: "making" }]);
  // Made: still held, now with its address, whatever the reply's text has reached.
  // The text is typed out after it arrives, so the surface itself steps
  // aside when the reply is showing the picture, not this list.
  const held = [{ id: "call-1", prompt: "a lighthouse", aspectRatio: "16:9", stage: "placing", url: STORED }];
  expect(pendingPictures(turn(tool("output-available", made)))).toEqual(held);
  expect(pendingPictures(turn(tool("output-available", made), { type: "text", text: "Here is your" }))).toEqual(held);
  expect(pendingPictures(turn(tool("output-available", made), { type: "text", text: `Here it is:\n\n![a lighthouse](${STORED})` }))).toEqual(held);
  // The reply after a tool call is a message of its own: the picture is held across it.
  const split = (text) => [...turn(tool("output-available", made)), { role: "assistant", parts: [{ type: "text", text }] }];
  expect(pendingPictures(split("Here is your"))).toEqual(held);
  // A turn already answered holds nothing for the next one.
  expect(pendingPictures([...turn(tool("output-available", made)), { role: "user", parts: [{ type: "text", text: "thanks" }] }])).toEqual([]);
  // Refused or failed: nothing is coming. Other tools, and a turn not yet answered, hold nothing.
  expect(pendingPictures(turn(tool("output-available", { output: "Not made: no credits. Tell your owner." })))).toEqual([]);
  expect(pendingPictures(turn(tool("output-error")))).toEqual([]);
  expect(pendingPictures(turn({ type: "dynamic-tool", toolName: "web_search", toolCallId: "c2", state: "input-available" }))).toEqual([]);
  expect(pendingPictures([{ role: "user", parts: [] }])).toEqual([]);
});

test("the chat draws only pictures from Mates' own file storage", () => {
  expect(isStoredPicture(STORED)).toBe(true);
  // Another Convex project's storage is not ours.
  expect(isStoredPicture("https://someone-elses-456.convex.cloud/api/storage/9f1c0c7e-0000-4000-8000-000000000000")).toBe(false);
  expect(isStoredPicture("https://evil.example/api/storage/x?leak=secret")).toBe(false);
  expect(isStoredPicture("https://happy-otter-123.convex.cloud/other/x")).toBe(false);
  expect(isStoredPicture("http://happy-otter-123.convex.cloud/api/storage/x")).toBe(false);
  expect(isStoredPicture("https://convex.cloud.evil.example/api/storage/x")).toBe(false);
  expect(isStoredPicture(undefined)).toBe(false);

  // A reply is typed out a few characters at a time: an address of ours
  // that is not whole yet is not a picture, and is not shown as a link.
  for (const cut of [20, 45, 60, STORED.length - 1]) {
    expect(isStoredPicture(STORED.slice(0, cut))).toBe(false);
    expect(isArrivingPicture(STORED.slice(0, cut))).toBe(true);
  }
  expect(isArrivingPicture(STORED)).toBe(false);
  expect(isArrivingPicture("https://reuters.com/a.png")).toBe(false);
  expect(isArrivingPicture("https")).toBe(false);
});

// ---- pictures a model draws in its own reply ---------------------------------

const DRAWS = "google/gemini-3-pro-image";
const dataUrl = (text, type = "image/png") => `data:${type};base64,${Buffer.from(text).toString("base64")}`;

/** A response body of these SSE events, cut into network chunks of `size` bytes. */
function stream(events, size = 37) {
  const bytes = new TextEncoder().encode(events.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join(""));
  return new ReadableStream({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  });
}

const events = async (body) =>
  (await new Response(body).text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => (line === "data: [DONE]" ? "[DONE]" : JSON.parse(line.slice(6))));

test("a model that draws is known from its seed and asked for images; any other request is left alone", () => {
  expect(toModelSpec({ modelId: DRAWS, name: "Nano Banana Pro", inputModalities: ["text", "image"], outputModalities: ["image", "text"], supportsReasoning: true, price1mInput: 2, price1mOutput: 12 }).drawsImages).toBe(true);
  expect("drawsImages" in toModelSpec({ modelId: "openai/gpt-4o", name: "GPT-4o", inputModalities: ["text"], outputModalities: ["text"], supportsReasoning: false, price1mInput: 2.5, price1mOutput: 10 })).toBe(false);

  noteDrawingModels([{ id: DRAWS, drawsImages: true }, { id: "openai/gpt-4o" }]);
  expect(drawsImages(DRAWS)).toBe(true);
  expect(drawsImages(`${DRAWS}:cheapest`)).toBe(true);
  expect(drawsImages("openai/gpt-4o")).toBe(false);

  // A mate's own chat carries generate_image; that is what marks the request.
  const tools = [{ type: "function", function: { name: "web_search" } }, { type: "function", function: { name: "generate_image" } }];
  const request = { model: DRAWS, messages: [], tools };
  expect(askForImages(request)).toBe(true);
  expect(request.modalities).toEqual(["image", "text"]);
  const plain = { model: "openai/gpt-4o", messages: [], tools };
  expect(askForImages(plain)).toBe(false);
  expect("modalities" in plain).toBe(false);
  // A request that already says what it wants is not second-guessed.
  expect(askForImages({ model: DRAWS, modalities: ["text"], tools })).toBe(false);
  // Any other agent on the same model (the builder, an evaluation, an AI
  // candidate), and a mate with pictures off, is not asked.
  const builder = { model: DRAWS, messages: [], tools: [{ type: "function", function: { name: "write" } }] };
  expect(askForImages(builder)).toBe(false);
  expect(askForImages({ model: DRAWS, messages: [] })).toBe(false);
  expect("modalities" in builder).toBe(false);
});

test("a picture in the answer's stream is kept and becomes a Markdown image line in the text; the rest passes as it was", async () => {
  const log = quiet();
  const kept = [];
  const store = async (picture) => {
    kept.push({ text: Buffer.from(picture.bytes).toString(), mediaType: picture.mediaType });
    return { storageId: `s${kept.length}`, url: `${STORED}-${kept.length}` };
  };
  const picture = dataUrl("the picture ".repeat(40), "image/webp");
  const sent = [
    { id: "gen-1", choices: [{ delta: { role: "assistant", content: "Here is " } }] },
    { id: "gen-1", choices: [{ delta: { content: "your logo:", images: [{ type: "image_url", image_url: { url: picture } }] } }] },
    // Sent again in the closing event, on the message this time: not a second picture.
    { id: "gen-1", choices: [{ finish_reason: "stop", delta: {}, message: { images: [{ image_url: { url: picture } }] } }] },
    { id: "gen-1", choices: [], usage: { cost: 0.14, prompt_tokens: 10, completion_tokens: 1300 } },
    "[DONE]",
  ];
  const out = await events(keepDrawnImages(stream(sent), DRAWS, store));

  expect(kept).toEqual([{ text: "the picture ".repeat(40), mediaType: "image/webp" }]);
  expect(out[0]).toEqual(sent[0]);
  expect(out[1]).toEqual({ id: "gen-1", choices: [{ delta: { content: `your logo:\n\n![picture](${STORED}-1)\n\n` } }] });
  expect(out[2]).toEqual({ id: "gen-1", choices: [{ finish_reason: "stop", delta: {}, message: {} }] });
  expect(out[3]).toEqual(sent[3]);
  expect(out[4]).toBe("[DONE]");

  // Held under the generation until the runtime reports whose response it was, and handed over once.
  expect(takeDrawn("gen-1")).toEqual([{ storageId: "s1", url: `${STORED}-1`, mediaType: "image/webp", bytes: 480, model: DRAWS }]);
  expect(takeDrawn("gen-1")).toEqual([]);
  log.mockRestore();
});

test("a picture that cannot be kept says so in the reply, and a stream without pictures is byte for byte the same", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const failing = async () => {
    throw new Error("upload failed with HTTP 500");
  };
  const out = await events(keepDrawnImages(stream([{ id: "gen-2", choices: [{ delta: { images: [{ image_url: { url: dataUrl("x") } }] } }] }]), DRAWS, failing));
  expect(out[0].choices[0].delta).toEqual({ content: "\n\n(A picture was drawn here but could not be kept.)\n\n" });
  expect(takeDrawn("gen-2")).toEqual([]);
  warn.mockRestore();

  // What the provider calls a picture but is not one is never stored.
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const stored = [];
  const keep = async (picture) => (stored.push(picture.mediaType), { storageId: `k${stored.length}`, url: `${STORED}-k${stored.length}` });
  const page = await events(keepDrawnImages(stream([{ id: "gen-4", choices: [{ delta: { images: [{ image_url: { url: dataUrl("<script>", "text/html") } }] } }] }]), DRAWS, keep));
  expect(page[0].choices[0].delta).toEqual({ content: "\n\n(A picture was drawn here but could not be kept.)\n\n" });
  expect(stored).toEqual([]);
  warned.mockRestore();

  // A reply keeps as many pictures as a turn may make, and says so once.
  const log = quiet();
  const many = Array.from({ length: TURN_IMAGES + 2 }, (_, i) => ({ id: "gen-5", choices: [{ delta: { images: [{ image_url: { url: dataUrl(`picture ${i}`) } }] } }] }));
  const text = (await events(keepDrawnImages(stream(many), DRAWS, keep))).map((event) => event.choices[0].delta.content ?? "").join("");
  expect(stored).toHaveLength(TURN_IMAGES);
  expect(text.match(/!\[picture\]/g)).toHaveLength(TURN_IMAGES);
  expect(text.match(/More pictures were drawn than a reply keeps/g)).toHaveLength(1);
  takeDrawn("gen-5");
  log.mockRestore();

  const plain = [{ id: "gen-3", choices: [{ delta: { content: 'the word "images" in text' } }] }, "[DONE]"];
  const before = await new Response(stream(plain)).text();
  expect(await new Response(keepDrawnImages(stream(plain, 5), DRAWS, failing)).text()).toBe(before);
});

// ---- the gate, the ledger and storage, against an in-memory database ---------

class MemoryDb {
  constructor(rows) {
    this.rows = rows;
    this.next = 1;
  }
  normalizeId(table, id) {
    return id.startsWith(`${table}:`) ? id : null;
  }
  find(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id);
  }
  async get(id) {
    const row = this.find(id);
    return row ? { ...row } : null;
  }
  async insert(table, value) {
    const row = { _id: `${table}:n${this.next++}`, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }
  async patch(id, value) {
    Object.assign(this.find(id), value);
  }
  async delete(id) {
    for (const rows of Object.values(this.rows)) {
      const at = rows.findIndex((row) => row._id === id);
      if (at >= 0) rows.splice(at, 1);
    }
  }
  query(table) {
    const tests = [];
    const q = {
      eq: (k, v) => (tests.push((r) => r[k] === v), q),
      gte: (k, v) => (tests.push((r) => r[k] >= v), q),
      lt: (k, v) => (tests.push((r) => r[k] < v), q),
    };
    const result = () => (this.rows[table] ?? []).filter((row) => tests.every((t) => t(row))).map((row) => ({ ...row }));
    return {
      withIndex: (_name, build) => {
        build?.(q);
        return {
          first: async () => result()[0] ?? null,
          unique: async () => result()[0] ?? null,
          collect: async () => result(),
          take: async (n) => result().slice(0, n),
        };
      },
    };
  }
}

const now = Date.now();
function world({ plan = "team", usedCredits = 0, todayRows = [] } = {}) {
  return new MemoryDb({
    mates: [{ _id: "mates:ada", organizationId: "organizations:acme", ownerId: "users:owner" }],
    organizations: [{ _id: "organizations:acme", plan, subscriptionStatus: "active" }],
    // The mate's owner holds a seat: a wallet's allotment is an active member's.
    memberships: [{ _id: "memberships:owner", orgId: "organizations:acme", userId: "users:owner", status: "active", role: "member" }],
    billingPeriods: [{ _id: "billingPeriods:p", organizationId: "organizations:acme", status: "active", plan, billingInterval: "monthly", periodStart: now - 1e9, periodEnd: now + 1e9 }],
    userCreditUsage: usedCredits
      ? [{ _id: "userCreditUsage:u", organizationId: "organizations:acme", userId: "users:owner", billingPeriodId: "billingPeriods:p", usedMicros: usedCredits * MICROS_PER_CREDIT, drawnMicros: 0 }]
      : [],
    creditGrants: [],
    organizationUsage: [],
    aiCostEvents: todayRows.map((row, i) => ({
      _id: `aiCostEvents:t${i}`, organizationId: "organizations:acme", siteKey: "mates.generate_image", occurredAt: now - 1_000, ...row,
    })),
    mateImages: [],
    stagedMateImages: [],
  });
}

async function withSecret(run) {
  const previous = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.FLUE_AGENT_SECRET;
    else process.env.FLUE_AGENT_SECRET = previous;
  }
}

const ask = { secret: "glue", instanceId: "mates:ada", siteKey: "mates.generate_image", provider: "openrouter", model: DEFAULT_IMAGE_MODEL, unit: "images", maxCostUsd: MAX_IMAGE_USD };

test("the gate allows a picture the wallet and the day cover, opens its row, and the settled row carries OpenRouter's own cost", async () => {
  const { authorizeToolSpend, recordToolCall } = await import("../apps/web/convex/ai/flueCosts.ts");
  const db = world();
  expect(await withSecret(() => authorizeToolSpend._handler({ db, scheduler }, { ...ask, callId: "c1" }))).toEqual({ ok: true });
  expect(db.rows.aiCostEvents).toEqual([
    expect.objectContaining({ idempotencyKey: "flue-tool:mates:ada:c1", status: "attempted", siteKey: "mates.generate_image", costCategory: "Mates", provider: "openrouter", model: DEFAULT_IMAGE_MODEL, userId: "users:owner", unit: "images" }),
  ]);
  const { maxCostUsd: _held, ...call } = ask;
  await withSecret(() => recordToolCall._handler({ db, scheduler }, { ...call, callId: "c1", quantity: 1, costUsd: 0.067, costIsProviderReported: true }));
  expect(db.rows.aiCostEvents).toHaveLength(1);
  expect(db.rows.aiCostEvents[0]).toMatchObject({ status: "completed", quantity: 1, costMicros: 67_000, costStatus: "provider_reported" });
});


/** A Convex ctx over `db` whose file storage holds `files` (id -> { contentType, size }); anything else is a small PNG. */
function storageCtx(db, files = {}) {
  const deleted = [];
  const scheduled = [];
  const fileOf = (id) => (id === "missing" || deleted.includes(id) ? null : (files[id] ?? { contentType: "image/png", size: 1234 }));
  db.system = { get: async (id) => fileOf(id) };
  return {
    deleted,
    scheduled,
    ctx: {
      db,
      storage: {
        generateUploadUrl: async () => "https://upload.example/once",
        getUrl: async (id) => (fileOf(id) ? `https://happy-otter-123.convex.cloud/api/storage/${id}` : null),
        delete: async (id) => void deleted.push(id),
      },
      scheduler: { runAfter: async (_ms, _fn, args) => void scheduled.push(args) },
    },
  };
}

const picture = { secret: "glue", mateId: "mates:ada", prompt: "a cat", model: DEFAULT_IMAGE_MODEL, mediaType: "image/png", bytes: 1234 };

test("a picture is kept under its mate and answered by storage's address; a removed mate's pictures are swept in batches", async () => {
  const { uploadUrl, save, sweep } = await import("../apps/web/convex/mates/images.ts");
  const db = world();
  const { ctx, deleted, scheduled } = storageCtx(db);

  await withSecret(async () => {
    await expect(uploadUrl._handler(ctx, { secret: "wrong", mateId: "mates:ada" })).rejects.toThrow("Invalid server secret");
    await expect(uploadUrl._handler(ctx, { secret: "glue", mateId: "mates:nobody" })).rejects.toThrow("No such mate");
    expect(await uploadUrl._handler(ctx, { secret: "glue", mateId: "mates:ada" })).toBe("https://upload.example/once");

    expect(await save._handler(ctx, { ...picture, storageId: "s1" })).toBe("https://happy-otter-123.convex.cloud/api/storage/s1");
    await expect(save._handler(ctx, { ...picture, storageId: "missing" })).rejects.toThrow("not in storage");
    expect(db.rows.mateImages).toEqual([
      expect.objectContaining({ mateId: "mates:ada", organizationId: "organizations:acme", ownerId: "users:owner", storageId: "s1", prompt: "a cat", model: DEFAULT_IMAGE_MODEL, mediaType: "image/png", bytes: 1234 }),
    ]);

    // 150 more: the sweep takes 100, asks to be run again, and the second run finishes.
    for (let i = 0; i < 150; i++) await save._handler(ctx, { ...picture, storageId: `b${i}` });
    await sweep._handler(ctx, { mateId: "mates:ada" });
    expect(db.rows.mateImages).toHaveLength(51);
    expect(scheduled).toEqual([{ mateId: "mates:ada" }]);
    await sweep._handler(ctx, { mateId: "mates:ada" });
    expect(db.rows.mateImages).toHaveLength(0);
    expect(deleted).toHaveLength(151);
    expect(scheduled).toHaveLength(1);
  });
});

test("only a picture of a size that is kept is stored: anything else is deleted and refused", async () => {
  const { stage, save } = await import("../apps/web/convex/mates/images.ts");
  const db = world();
  const { ctx, deleted } = storageCtx(db, {
    page: { contentType: "text/html", size: 300 },
    huge: { contentType: "image/png", size: 21 * 1024 * 1024 },
    untyped: { size: 300 },
  });
  await withSecret(async () => {
    await expect(save._handler(ctx, { ...picture, storageId: "page" })).rejects.toThrow("Not a picture that can be kept");
    await expect(save._handler(ctx, { ...picture, storageId: "huge" })).rejects.toThrow("Not a picture that can be kept");
    await expect(stage._handler(ctx, { secret: "glue", storageId: "untyped" })).rejects.toThrow("Not a picture that can be kept");
  });
  expect(deleted).toEqual(["page", "huge", "untyped"]);
  expect(db.rows.mateImages).toEqual([]);
  expect(db.rows.stagedMateImages).toEqual([]);
});

test("a picture a model drew is staged until its mate claims it; one nobody claims, or that could not be saved, leaves storage", async () => {
  const { uploadUrl, stage, save, discard, sweepStaged, STAGED_FOR_MS } = await import("../apps/web/convex/mates/images.ts");
  const db = world();
  const { ctx, deleted } = storageCtx(db);
  await withSecret(async () => {
    // Uploaded before its mate is known, and shown from its address at once.
    expect(await uploadUrl._handler(ctx, { secret: "glue" })).toBe("https://upload.example/once");
    expect(await stage._handler(ctx, { secret: "glue", storageId: "d1" })).toBe("https://happy-otter-123.convex.cloud/api/storage/d1");
    await expect(stage._handler(ctx, { secret: "glue", storageId: "missing" })).rejects.toThrow("not in storage");
    await expect(stage._handler(ctx, { secret: "wrong", storageId: "d1" })).rejects.toThrow("Invalid server secret");
    await stage._handler(ctx, { secret: "glue", storageId: "d2" });
    await stage._handler(ctx, { secret: "glue", storageId: "d3" });
    expect(db.rows.stagedMateImages.map((row) => row.storageId)).toEqual(["d1", "d2", "d3"]);

    // Claimed: it has its row and is no longer staged.
    await save._handler(ctx, { ...picture, storageId: "d1", prompt: "Drawn by the model in its reply" });
    expect(db.rows.stagedMateImages.map((row) => row.storageId)).toEqual(["d2", "d3"]);

    // Too young to sweep; an hour on, the unclaimed ones go and the claimed one stays.
    await sweepStaged._handler(ctx, {});
    expect(deleted).toEqual([]);
    for (const row of db.rows.stagedMateImages) row.stagedAt -= STAGED_FOR_MS + 1;
    await sweepStaged._handler(ctx, {});
    expect(deleted).toEqual(["d2", "d3"]);
    expect(db.rows.stagedMateImages).toEqual([]);
    expect(db.rows.mateImages.map((row) => row.storageId)).toEqual(["d1"]);

    // An upload whose save failed is discarded; a kept picture is not.
    await discard._handler(ctx, { secret: "glue", storageId: "u1" });
    await discard._handler(ctx, { secret: "glue", storageId: "d1" });
    expect(deleted).toEqual(["d2", "d3", "u1"]);
    await expect(discard._handler(ctx, { secret: "wrong", storageId: "d1" })).rejects.toThrow("Invalid server secret");
  });
});

test("a reply's sources name the model and the description behind its pictures, to the mate's owner only", async () => {
  const { save, details } = await import("../apps/web/convex/mates/images.ts");
  const db = world();
  db.rows.users = [{ _id: "users:owner", clerkId: "clerk_owner" }, { _id: "users:other", clerkId: "clerk_other" }];
  db.rows.memberships = [
    { _id: "memberships:o", orgId: "organizations:acme", userId: "users:owner", status: "active", role: "member" },
    { _id: "memberships:x", orgId: "organizations:acme", userId: "users:other", status: "active", role: "member" },
  ];
  db.rows.mates.push({ _id: "mates:bob", organizationId: "organizations:acme", ownerId: "users:other" });
  db.rows.aiModels = [{ _id: "aiModels:a", modelId: DEFAULT_IMAGE_MODEL, name: "Google: Nano Banana 2" }];
  const { ctx } = storageCtx(db);
  const as = (clerkId) => ({ ...ctx, auth: { getUserIdentity: async () => ({ subject: clerkId }) } });
  const url = "https://happy-otter-123.convex.cloud/api/storage/s1";

  await withSecret(async () => {
    await save._handler(ctx, { ...picture, storageId: "s1", prompt: "A lighthouse at dusk, flat illustration", width: 1344, height: 768 });
    await save._handler(ctx, { ...picture, storageId: "s2", model: "black-forest-labs/flux.2-pro", prompt: "A cat" });
  });
  expect(await details._handler(as("clerk_owner"), { mateId: "mates:ada", urls: [url, url.replace("s1", "s2"), "https://happy-otter-123.convex.cloud/api/storage/unknown"] })).toEqual([
    // Its size too, when the host could read it, so the reply holds its shape before it loads.
    { url, model: DEFAULT_IMAGE_MODEL, modelLabel: "Nano Banana 2", prompt: "A lighthouse at dusk, flat illustration", width: 1344, height: 768 },
    // A model the registry does not list is called by its id's last part.
    { url: url.replace("s1", "s2"), model: "black-forest-labs/flux.2-pro", modelLabel: "flux.2-pro", prompt: "A cat" },
  ]);
  // Not the owner, and not through another mate.
  expect(await details._handler(as("clerk_other"), { mateId: "mates:ada", urls: [url] })).toEqual([]);
  expect(await details._handler(as("clerk_other"), { mateId: "mates:bob", urls: [url] })).toEqual([]);
});

// ---- the picture models an account has on -------------------------------------

function settingsWorld(role = "admin") {
  const db = new MemoryDb({
    users: [{ _id: "users:ann", clerkId: "clerk_ann" }],
    memberships: [{ _id: "memberships:m", orgId: "organizations:acme", userId: "users:ann", status: "active", role }],
    orgModelOverrides: [],
    aiModels: [
      { _id: "aiModels:a", modelId: "google/gemini-3.1-flash-image", name: "Google: Nano Banana 2", provider: "google", inputModalities: ["text"], outputModalities: ["image", "text"], price1mInput: 0.5, price1mOutput: 3 },
      { _id: "aiModels:b", modelId: "openai/gpt-5.4-image-2", name: "OpenAI: GPT-5.4 Image 2", provider: "openai", inputModalities: ["text"], outputModalities: ["image", "text"], price1mInput: 8, price1mOutput: 15 },
      { _id: "aiModels:c", modelId: "openai/gpt-4o", name: "OpenAI: GPT-4o", provider: "openai", inputModalities: ["text"], outputModalities: ["text"], price1mInput: 2.5, price1mOutput: 10 },
      { _id: "aiModels:d", modelId: "openrouter/auto", name: "Auto Router", provider: "openrouter", inputModalities: ["text"], outputModalities: ["text", "image"], price1mInput: 0, price1mOutput: 0 },
    ],
  });
  // The settings queries read every model; the fake's query() needs an index to filter by.
  const query = db.query.bind(db);
  db.query = (table) => ({ ...query(table), collect: async () => (db.rows[table] ?? []).map((row) => ({ ...row })) });
  return { db, auth: { getUserIdentity: async () => ({ subject: "clerk_ann" }) } };
}

test("mates make pictures with the picture models that are on, one of which always is", async () => {
  const { imageModelsFor } = await import("../apps/web/convex/lib/ai/imageModel.ts");
  const { access, setEnabled } = await import("../apps/web/convex/ai/models.ts");
  const ctx = settingsWorld();
  ctx.db.rows.orgModelAccess = [];
  const org = { organizationId: "organizations:acme" };
  const NANO = { id: DEFAULT_IMAGE_MODEL, label: "Nano Banana 2" };
  const GPT = { id: "openai/gpt-5.4-image-2", label: "GPT-5.4 Image 2" };

  // From the start: the default, on without anyone touching a switch, and shown as on.
  expect(await imageModelsFor(ctx, "organizations:acme")).toEqual([NANO]);
  expect((await access._handler(ctx, org))[DEFAULT_IMAGE_MODEL]).toBe(true);

  // The last picture model cannot be turned off.
  await expect(setEnabled._handler(ctx, { ...org, modelId: DEFAULT_IMAGE_MODEL, enabled: false })).rejects.toThrow("Keep one picture model on");
  expect(ctx.db.rows.orgModelAccess).toEqual([]);

  // Another turned on: both are a mate's to use, the default first. A chat model turned on is not a picture model.
  await setEnabled._handler(ctx, { ...org, modelId: GPT.id, enabled: true });
  await setEnabled._handler(ctx, { ...org, modelId: "openai/gpt-4o", enabled: true });
  expect(await imageModelsFor(ctx, "organizations:acme")).toEqual([NANO, GPT]);

  // Now the default can go, and the other is the one left; it in turn cannot.
  await setEnabled._handler(ctx, { ...org, modelId: DEFAULT_IMAGE_MODEL, enabled: false });
  expect(await imageModelsFor(ctx, "organizations:acme")).toEqual([GPT]);
  expect((await access._handler(ctx, org))[DEFAULT_IMAGE_MODEL]).toBe(false);
  await expect(setEnabled._handler(ctx, { ...org, modelId: GPT.id, enabled: false })).rejects.toThrow("Keep one picture model on");
  // Turning a chat model off is never held back by this.
  await setEnabled._handler(ctx, { ...org, modelId: "openai/gpt-4o", enabled: false });

  // A model the registry stops serving is not offered; with none left, the default still is.
  ctx.db.rows.aiModels = ctx.db.rows.aiModels.filter((row) => row.modelId !== GPT.id);
  expect(await imageModelsFor(ctx, "organizations:acme")).toEqual([{ id: DEFAULT_IMAGE_MODEL, label: "Nano Banana 2" }]);

  // Only an admin turns models on and off.
  const member = settingsWorld("member");
  await expect(setEnabled._handler(member, { ...org, modelId: GPT.id, enabled: true })).rejects.toThrow("Only organization admins");
});

