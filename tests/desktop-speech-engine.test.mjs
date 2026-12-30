import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSpeechEngine, FILES } from "../apps/desktop/electron/speech-engine.cjs";

// The engine that reads a message out loud, with a stand-in for the process and for the download.

const file = (name, text, more) => ({ name, url: `https://voice.test/${name}`, size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), text, ...more });
const files = [file("config.json", "{}"), file("model.q8.gguf", "m".repeat(5000)), file("one.safetensors", "one", { voice: "harper" })];
const tick = (ms = 5) => new Promise((go) => setTimeout(go, ms));
const failure = (promise) => promise.then(() => null, (e) => e);

let dir, workers, asked, engine;
beforeEach(() => { dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mates-voice-")), "voice"); workers = []; asked = []; });
afterEach(() => { engine?.close(); fs.rmSync(path.dirname(dir), { recursive: true, force: true }); });

/** The process: it is given messages, and the test says what comes back. */
class Worker extends EventEmitter {
  said = [];
  killed = false;
  constructor() { super(); workers.push(this); }
  postMessage(m) { this.said.push(m); }
  kill() { this.killed = true; }
  says = () => this.said.filter((m) => m.type === "say");
}
const serve = (url) => { asked.push(url); return Promise.resolve(new Response(files.find((f) => f.url === url).text)); };
const make = (more = {}) => (engine = createSpeechEngine({ dir, files, able: true, program: "/program", fork: () => new Worker(), fetch: serve, ...more }));
const put = () => { fs.mkdirSync(dir, { recursive: true }); for (const f of files) fs.writeFileSync(path.join(dir, f.name), f.text); };
const until = async (is) => { for (let i = 0; i < 400 && !is(); i++) await tick(); expect(is()).toBeTruthy(); };

test("the real files are pinned, and there is one for each voice", () => {
  make();
  expect(engine.voices()[0]).toEqual({ id: "harper", name: "Harper" });
  expect(FILES.filter((f) => f.voice).map((f) => f.voice)).toEqual(engine.voices().map((v) => v.id));
  for (const f of FILES) { expect(f.url).toMatch(/\/resolve\/[0-9a-f]{40}\//); expect(f.sha256).toMatch(/^[0-9a-f]{64}$/); }
});

test("the first start fetches the voice, tells how far it is, and then speaks; the next one fetches nothing", async () => {
  const told = [];
  make({ onProgress: (n) => told.push(n) });
  expect(engine.ready()).toBe(false);
  expect(asked).toEqual([]);
  const chunks = [];
  const first = engine.start({ text: "Hello.", onChunk: (c) => chunks.push(c) });
  await until(() => workers[0]?.says().length);
  expect(engine.ready()).toBe(true);
  expect(told.at(-1)).toBe(1);
  expect([...told].sort((a, b) => a - b)).toEqual(told);
  expect(fs.readdirSync(dir).sort()).toEqual(files.map((f) => f.name).sort());
  expect(workers[0].said[0]).toMatchObject({ type: "load", dir, program: "/program" });
  const { id, voice } = workers[0].says()[0];
  expect(voice).toBe("harper");
  const pcm = new Float32Array([0.5]);
  workers[0].emit("message", { type: "sound", id, sampleRate: 24000, pcm });
  workers[0].emit("message", { type: "done", id });
  await first;
  expect(chunks).toEqual([{ sampleRate: 24000, pcm }]);

  const second = engine.start({ text: "Again.", voice: "miles", onChunk() {} });
  await until(() => workers[0].says().length === 2);
  expect(workers[0].says()[1].voice).toBe("miles");
  workers[0].emit("message", { type: "done", id: workers[0].says()[1].id });
  await second;
  expect(asked.length).toBe(3);
  expect(workers.length).toBe(1);
});

test("a file that is not the right one is never kept, and the next start tries again", async () => {
  let bad = true;
  make({ fetch: (url) => (bad && url.endsWith("gguf") ? Promise.resolve(new Response("x".repeat(5000))) : serve(url)) });
  expect((await failure(engine.start({ text: "Hello.", onChunk() {} }))).code).toBe("download");
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
  expect(engine.ready()).toBe(false);
  bad = false;
  void failure(engine.start({ text: "Hello.", onChunk() {} }));
  await until(() => workers.length);
  expect(asked.filter((url) => url.endsWith("config.json")).length).toBe(1); // what was right was kept
});

test("no connection, a refusal and a download that goes silent are told apart", async () => {
  make({ fetch: () => Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED")) });
  expect((await failure(engine.start({ text: "Hello.", onChunk() {} }))).code).toBe("offline");
  make({ fetch: () => Promise.resolve(new Response("no", { status: 503 })) });
  expect((await failure(engine.start({ text: "Hello.", onChunk() {} }))).code).toBe("download");
  make({ stuck: 20, fetch: (_url, { signal }) => new Promise((_go, no) => signal.addEventListener("abort", () => no(signal.reason))) });
  expect((await failure(engine.start({ text: "Hello.", onChunk() {} }))).code).toBe("download");
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("stopping while it fetches ends the wait, not the download", async () => {
  let go;
  make({ fetch: async (url) => { await new Promise((r) => { if (go) r(); else go = r; }); return serve(url); } });
  const stop = new AbortController();
  const start = failure(engine.start({ text: "Hello.", signal: stop.signal, onChunk() {} }));
  await until(() => go);
  stop.abort();
  expect((await start).name).toBe("AbortError");
  go();
  await until(engine.ready);
  expect(workers).toEqual([]);
});

test("a stopped one gives no more sound, and the next one is not disturbed by it", async () => {
  put();
  make();
  const heard = [], stop = new AbortController();
  const first = failure(engine.start({ text: "One.", signal: stop.signal, onChunk: () => heard.push("one") }));
  await until(() => workers[0]?.says().length);
  const { id } = workers[0].says()[0];
  workers[0].emit("message", { type: "sound", id });
  stop.abort();
  expect((await first).name).toBe("AbortError");
  expect(workers[0].said.at(-1)).toEqual({ type: "stop", id });
  const second = engine.start({ text: "Two.", onChunk: () => heard.push("two") });
  await until(() => workers[0].says().length === 2);
  workers[0].emit("message", { type: "sound", id });
  workers[0].emit("message", { type: "done", id });
  workers[0].emit("message", { type: "sound", id: workers[0].says()[1].id });
  workers[0].emit("message", { type: "done", id: workers[0].says()[1].id });
  await second;
  expect(heard).toEqual(["one", "two"]);
});

test("when the process dies or goes silent the start fails, and the next one has a new process", async () => {
  put();
  make({ stuck: 30 });
  const first = failure(engine.start({ text: "One.", onChunk() {} }));
  await until(() => workers.length);
  workers[0].emit("exit", 9);
  expect((await first).message).toContain("stopped (9)");
  expect((await failure(engine.start({ text: "Two.", onChunk() {} }))).message).toContain("does not answer");
  expect(workers[1].killed).toBe(true);
  const third = engine.start({ text: "Three.", onChunk() {} });
  await until(() => workers.length === 3);
  workers[2].emit("message", { type: "done", id: workers[2].says()[0].id });
  await third;
});

test("a file spoiled on the disk is thrown away, and fetched again by the next start", async () => {
  put();
  make();
  const first = failure(engine.start({ text: "One.", onChunk() {} }));
  await until(() => workers.length);
  workers[0].emit("message", { type: "failed", message: "model.q8.gguf is spoiled", spoiled: "model.q8.gguf" });
  expect((await first).message).toContain("spoiled");
  expect(workers[0].killed).toBe(true);
  void failure(engine.start({ text: "Two.", onChunk() {} }));
  await until(() => workers.length === 2);
  expect(asked).toEqual([files[1].url]);
});

test("the process goes after a while without a word, and at the end", async () => {
  put();
  make({ idle: 20 });
  const first = engine.start({ text: "One.", onChunk() {} });
  await until(() => workers.length);
  await tick(40);
  expect(workers[0].killed).toBe(false); // it still has something to say
  workers[0].emit("message", { type: "done", id: workers[0].says()[0].id });
  await first;
  await until(() => workers[0].killed);
  const second = failure(engine.start({ text: "Two.", onChunk() {} }));
  await until(() => workers.length === 2);
  engine.close();
  expect((await second).message).toContain("closing");
  expect(workers[1].killed).toBe(true);
  expect(await failure(engine.start({ text: "Three.", onChunk() {} }))).toBeTruthy();
});

test("a Mac that cannot run it is told so", async () => {
  expect(make({ able: false }).available()).toBe(false);
  expect(make({ program: null }).available()).toBe(false);
  expect(make().available()).toBe(true);
  expect(await failure(make({ able: false }).start({ text: "One.", onChunk() {} }))).toBeTruthy();
});

test("the voice can be removed: only its own files go, what is being said ends, and the next start fetches it again", async () => {
  put();
  fs.writeFileSync(path.join(dir, "model.q8.gguf.123.part"), "half");
  fs.writeFileSync(path.join(dir, "mine.txt"), "keep");
  make();
  const first = failure(engine.start({ text: "One.", onChunk() {} }));
  await until(() => workers.length);
  const gone = engine.remove();
  const second = engine.start({ text: "Two.", onChunk() {} }); // waits until it is gone
  await gone;
  expect((await first).name).toBe("AbortError");
  expect(workers[0].killed).toBe(true);
  await until(() => workers.length === 2);
  expect(asked.length).toBe(3);
  workers[1].emit("message", { type: "done", id: workers[1].says()[0].id });
  await second;
  await engine.remove();
  expect(engine.ready()).toBe(false);
  expect(fs.readdirSync(dir)).toEqual(["mine.txt"]);
  fs.rmSync(path.join(dir, "mine.txt"));
  await engine.remove(); // with nothing there it is fine too
  expect(fs.existsSync(dir)).toBe(false);
});

test("removing it while it is fetched stops the download", async () => {
  let began = false;
  make({ fetch: (_url, { signal }) => { began = true; return new Promise((_go, no) => signal.addEventListener("abort", () => no(signal.reason))); } });
  const start = failure(engine.start({ text: "One.", onChunk() {} }));
  await until(() => began);
  await engine.remove();
  expect((await start).name).toBe("AbortError");
  expect(fs.existsSync(dir)).toBe(false);
});
