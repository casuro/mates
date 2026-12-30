// The voice that reads messages out loud: Phonon 31M by Gradium, on this Mac. Nothing that is read leaves it. English only.
// The model and its voices are fetched once, on the first start, and kept in `dir`; the program that runs them comes with the app
// (the package phonon-tts). It runs in a process of its own (speech-worker.cjs), started when there is something to say and
// ended a few minutes after, which is what gives its memory back.

const fs = require("node:fs");
const path = require("node:path");
const { failedFetch, fetchFile } = require("./fetch-file.cjs");

const MODEL = "https://huggingface.co/gradium/phonon-31m-en/resolve/a924866d9e6e2ad91fc3c797d3ef28587f021026/";
const VOICE = "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/";

/** The first one speaks when none is named. */
const VOICES = [
  { id: "harper", name: "Harper", at: "4SZHfMpw-p46Ywgs.safetensors", sha256: "6b3da6e2d796a20c51af892c482bd6509fb88267a221aff83c870843dee2a123" },
  { id: "everly", name: "Everly", at: "vjFyp2BcCyTlUmYb.safetensors", sha256: "958ea94da14f46dd48c7f64adac11ed2ad2aa45f7ccd165dfebab5272664402e" },
  { id: "miles", name: "Miles", at: "d9XCyhjo4JhkHF1d.safetensors", sha256: "eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8" },
  { id: "maeve", name: "Maeve", at: "6PWnV0Nq4wu7RVBT.safetensors", sha256: "56494ee67d533ad227ff0dfd0b1c13ff5aa91f1ad6e596e66c2986ba3005e844" },
];
const FILES = [
  { name: "config.json", url: `${MODEL}config.json`, size: 4634, sha256: "b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85" },
  { name: "tokenizer.json", url: `${MODEL}tokenizer.json`, size: 277967, sha256: "691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936" },
  { name: "model.q8.gguf", url: `${MODEL}model.q8.gguf`, size: 64512352, sha256: "a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae" },
  ...VOICES.map((v) => ({ name: v.at, url: VOICE + v.at, size: 256136, sha256: v.sha256, voice: v.id })),
];

const IDLE = 3 * 60_000; // ms without a word before the process ends
const STUCK = 20_000; // ms a process with something to say may be silent, and a download without a byte

/** In the built app beside this file (package.json, build.files); before that, where bun put it. */
const programIn = () => [path.join(__dirname, "phonon"), path.join(__dirname, "../node_modules/phonon-tts")].find((at) => fs.existsSync(path.join(at, "wasm/phonon_tts_bg.wasm")));

const forkWorker = () => require("electron").utilityProcess.fork(path.join(__dirname, "speech-worker.cjs"), [], { serviceName: "Mates voice", stdio: "ignore", env: {} });

const aborted = () => Object.assign(new Error("It is not wanted any more."), { name: "AbortError" });

function createSpeechEngine({
  dir, onProgress = () => {}, files = FILES, idle = IDLE, stuck = STUCK, program = programIn(), fork = forkWorker,
  fetch, able = process.platform === "darwin" && process.arch === "arm64",
}) {
  const at = (f) => path.join(dir, f.name);
  const here = (f) => { try { return fs.statSync(at(f)).size === f.size; } catch { return false; } };
  const ready = () => files.every(here);

  let closed = false;
  let fetching = null; // the one download, shared by whoever waits for it: { done, stop }
  let removing = null;

  async function fetchAll(stop) {
    await fs.promises.mkdir(dir, { recursive: true });
    const all = files.reduce((n, f) => n + f.size, 0);
    let done = 0, told = -1;
    const tell = (bytes) => { const part = Math.floor((bytes / all) * 100); if (part > told && part < 100) { told = part; onProgress(part / 100); } };
    for (const f of files) {
      tell(done);
      if (!here(f)) await fetchFile({ ...f, to: at(f), stop, stuck, fetch, onBytes: (n) => tell(done + n) });
      done += f.size;
    }
    onProgress(1);
  }
  function fetched() {
    if (!fetching) {
      const stop = new AbortController();
      const done = fetchAll(stop.signal).catch((e) => { throw stop.signal.aborted ? aborted() : failedFetch("the voice", e); }).finally(() => { fetching = null; });
      fetching = { done, stop: () => stop.abort() };
    }
    return fetching.done;
  }

  let worker = null; // { process, timer }
  let count = 0;
  const jobs = new Map(); // id -> { onChunk, resolve, reject }: what the process has been asked to say and somebody still waits for

  /** Ends the process. Whoever waits for it is told why; the next start begins a new one. */
  function end(why) {
    const old = worker;
    worker = null;
    clearTimeout(old?.timer);
    const waiting = [...jobs.values()];
    jobs.clear();
    try { old?.process.kill(); } catch {}
    for (const job of waiting) job.reject(why);
  }

  /** With something to say it may not go silent; with nothing to say it goes after a while. */
  function wait() {
    if (!worker) return;
    clearTimeout(worker.timer);
    worker.timer = jobs.size ? setTimeout(() => end(new Error("the voice does not answer")), stuck) : setTimeout(() => end(), idle);
    worker.timer.unref?.();
  }

  function heard(m) {
    if (m.type === "failed") {
      // A file that is not what was fetched: gone, so that the next start fetches it again.
      const bad = files.find((f) => f.name === m.spoiled);
      if (bad) fs.rmSync(at(bad), { force: true });
      return end(new Error(m.message)); // what broke in there may have left it in any state
    }
    const job = jobs.get(m.id);
    if (m.type === "sound") job?.onChunk({ sampleRate: m.sampleRate, pcm: m.pcm });
    if (m.type === "done" && job) { jobs.delete(m.id); job.resolve(); }
    wait();
  }

  function begin() {
    if (worker) return;
    const mine = (worker = { process: fork(), timer: undefined });
    mine.process.on("message", (m) => { if (worker === mine) heard(m); });
    mine.process.on("exit", (code) => { if (worker === mine) end(new Error(`the voice stopped (${code})`)); });
    mine.process.postMessage({ type: "load", dir, program, files: files.map(({ name, sha256, voice }) => ({ name, sha256, voice })) });
  }

  const say = ({ text, voice, signal, onChunk }) => new Promise((resolve, reject) => {
    begin();
    const id = ++count;
    const stop = () => {
      if (!jobs.delete(id)) return;
      worker?.process.postMessage({ type: "stop", id });
      wait();
      reject(aborted());
    };
    const over = (go) => (value) => { signal?.removeEventListener("abort", stop); go(value); };
    jobs.set(id, { onChunk, resolve: over(resolve), reject: over(reject) });
    signal?.addEventListener("abort", stop, { once: true });
    worker.process.postMessage({ type: "say", id, text, voice: VOICES.some((v) => v.id === voice) ? voice : VOICES[0].id });
    wait();
  });

  /** `work`, unless the signal comes first. The work goes on behind. */
  const unlessStopped = (work, signal) => new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    signal?.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal?.removeEventListener("abort", stop));
  });

  /** All that was fetched, and what a download that was cut off left behind. */
  async function clear() {
    end(aborted());
    const download = fetching?.done;
    fetching?.stop();
    await download?.catch(() => {});
    const ours = (name) => files.some((f) => name === f.name || (name.startsWith(`${f.name}.`) && name.endsWith(".part")));
    const names = await fs.promises.readdir(dir).catch(() => []);
    for (const name of names.filter(ours)) await fs.promises.rm(path.join(dir, name), { force: true });
    await fs.promises.rmdir(dir).catch(() => {}); // not if there is something else in it
  }

  const available = () => Boolean(able && program);

  return {
    voices: () => VOICES.map(({ id, name }) => ({ id, name })),
    /** Is all of it on this Mac? */
    ready,
    /** Can this Mac run it at all? */
    available,
    /**
     * Says `text`. onChunk gets 80 ms of sound at a time; it resolves when all of it was given. Starts wait for each other.
     * Fetches the voice first if it is not here: that fails with the code "offline" or "download".
     */
    async start({ text, voice, signal, onChunk }) {
      if (closed || !available()) throw new Error("there is no voice here");
      if (signal?.aborted) throw aborted();
      await removing;
      if (!ready()) await unlessStopped(fetched(), signal);
      if (closed) throw new Error("there is no voice here");
      if (signal?.aborted) throw aborted();
      await say({ text, voice, signal, onChunk });
    },
    /** Takes the voice off this Mac again; what is being said or fetched ends as if stopped. The next start fetches it anew. */
    remove: () => (removing ??= clear().finally(() => { removing = null; })),
    close() {
      closed = true;
      fetching?.stop();
      end(new Error("the app is closing"));
    },
  };
}

module.exports = { createSpeechEngine, FILES };
