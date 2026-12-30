// The process the voice runs in (speech-engine.cjs starts it): Phonon, as WebAssembly, on one core.
//
//   in   { type: "load", dir, program, files } once, then { type: "say", id, text, voice } and { type: "stop", id }
//   out  { type: "sound", id, sampleRate, pcm }, { type: "done", id }, { type: "failed", message, spoiled? }: after a failure it is of no more use

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const port = process.parentPort;
// The package's own: the same words in the same voice always sound the same.
const TEMPERATURE = 0.3;
const SEED = 4242424242424242n;

let model;
const voices = {}; // our id -> the model's number for it
let speaking = null; // the id being said
const stopped = new Set(); // ids that wait for their turn and are not wanted any more
const waiting = new Set();

async function load({ dir, program, files }) {
  const wasm = await import(pathToFileURL(path.join(program, "wasm/phonon_tts.js")).href);
  await wasm.default({ module_or_path: fs.readFileSync(path.join(program, "wasm/phonon_tts_bg.wasm")) });
  const read = (f) => {
    const bytes = fs.readFileSync(path.join(dir, f.name));
    if (createHash("sha256").update(bytes).digest("hex") !== f.sha256) throw Object.assign(new Error(`${f.name} is spoiled`), { spoiled: f.name });
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  };
  const named = (name) => read(files.find((f) => f.name === name));
  model = await wasm.Model.load(named("model.q8.gguf"), named("tokenizer.json"), named("config.json"), "q8", "en", undefined, undefined, "cpu");
  for (const f of files) if (f.voice) voices[f.voice] = model.add_voice(read(f));
}

async function say({ id, text, voice }) {
  waiting.delete(id);
  if (!stopped.delete(id)) {
    speaking = id;
    const sampleRate = model.sample_rate();
    model.start_generation(voices[voice], text, TEMPERATURE, SEED);
    while (speaking === id && model.next_chunk() !== undefined) {
      while (speaking === id) {
        const pcm = await model.generation_step();
        if (pcm === undefined || speaking !== id) break;
        port.postMessage({ type: "sound", id, sampleRate, pcm });
        await new Promise(setImmediate); // lets a stop in
      }
    }
    if (speaking !== id) model.stop_generation();
    speaking = null;
  }
  port.postMessage({ type: "done", id });
}

let line = Promise.resolve();
let broken = false;
const next = (work) => {
  line = line.then(() => (broken ? undefined : work())).catch((e) => {
    broken = true;
    port.postMessage({ type: "failed", message: String(e?.message || e), spoiled: e?.spoiled });
  });
};

port.on("message", ({ data }) => {
  if (data.type === "load") next(() => load(data));
  if (data.type === "say") { waiting.add(data.id); next(() => say(data)); }
  if (data.type === "stop") { if (speaking === data.id) speaking = null; else if (waiting.has(data.id)) stopped.add(data.id); }
});
