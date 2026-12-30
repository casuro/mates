// Reads a message out loud: its sentences go to a voice one after the other, and what the voice makes of them goes to the window, which plays it
// (src/speaker.ts). One message at a time.
//
//   use(engine)  what speaks (speech-engine.cjs). Until there is one, or while it says it is not `available()`, nothing offers to read.
//                start({ text, voice, signal, onChunk }) says one sentence: onChunk({ sampleRate, pcm }) as sound comes, `pcm` a Float32Array of
//                one channel. It resolves when the sentence is whole. `signal`: it is not wanted any more. The first ever fetches the voices,
//                and fails with the code "offline" or "download" when it cannot. voices() is [{ id, name }], the usual one first
//   progress     told how much of the voices is here, 0 to 1
//   on           (news): { id, progress } while they come, { id, sampleRate, pcm }, then { id, end: true } or { id, error }. Nothing more of a
//                message that was stopped

const { speakable } = require("./speech-text.cjs");

const WORDS = { offline: "The voice could not be downloaded: this Mac is offline.", download: "The voice could not be downloaded." };
const AHEAD = 30_000; // ms of sound the window may have in hand before the voice goes on

function createSpeech({ on, ahead = AHEAD, now = Date.now }) {
  let engine = null, current = null; // { id, stop }

  /** Resolves after `ms`, or at once when it is stopped. */
  const pause = (ms, signal) => new Promise((go) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); go(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });

  async function read(id, sentences, voice, signal) {
    let began = 0, made = 0; // when its first sound went out, and ms of sound since
    const tell = (news) => { if (!signal.aborted) on({ id, ...news }); };
    const onChunk = ({ sampleRate, pcm }) => {
      if (signal.aborted || !pcm.length) return;
      began ||= now();
      made += (pcm.length / sampleRate) * 1000;
      // Sent as it is, a view of a larger piece of memory would take all of it along.
      tell({ sampleRate, pcm: pcm.byteLength === pcm.buffer.byteLength ? pcm : pcm.slice() });
    };
    try {
      for (const text of sentences) {
        const extra = began ? made - (now() - began) - ahead : 0;
        if (extra > 0) await pause(extra, signal);
        if (signal.aborted) return;
        await engine.start({ text, voice, signal, onChunk });
      }
      if (!made) throw new Error("the voice made no sound");
      tell({ end: true });
    } catch (e) {
      if (signal.aborted) return;
      console.error(`[mates] a message could not be read out loud: ${e?.message}`);
      tell({ error: WORDS[e?.code] ?? "This message could not be read out loud." });
    } finally { if (current?.stop.signal === signal) current = null; }
  }

  /** Without an id, whatever is being read. */
  function stop(id) {
    if (!current || (id !== undefined && current.id !== id)) return;
    current.stop.abort();
    current = null;
  }

  return {
    use(one) { engine = one; },
    /** What the window knows of it (State.speech): null while there is no voice that can run. */
    state: () => (engine?.available() ? { voices: engine.voices(), kept: engine.ready() } : null),
    progress(part) { if (current) on({ id: current.id, progress: part }); },
    /** `id`: a new one each time, by which the window knows what comes. */
    start({ id, text, voice } = {}) {
      if (!engine?.available()) throw new Error("There is no voice to read this out loud.");
      const sentences = speakable(text);
      if (!sentences.length) throw new Error("There is nothing in this message to read out loud.");
      stop();
      const mine = { id, stop: new AbortController() };
      current = mine;
      void read(id, sentences, voice, mine.stop.signal);
    },
    stop,
    /** Takes the fetched voices off this Mac. The next message that is read fetches them again. */
    async remove() { stop(); await engine?.remove(); },
    close() { stop(); engine?.close(); engine = null; },
  };
}

module.exports = { createSpeech };
