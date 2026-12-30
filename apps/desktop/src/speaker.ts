import type { SpeechApi, Spoken } from "./types";

/** What is being read out loud, by its item. "loading": nothing is heard yet. "fetching": the voices come first, `part` of them is here. "failed": it can be tried again. */
export type Speaking = { item: string; phase: "loading" | "fetching" | "playing" | "failed"; part?: number } | null;

const LEAD = 0.06; // s from the first sound that came to when it is heard, and again after it ran out

/** Plays what the main process says of one message at a time (electron/speech.cjs), each piece right after the one before while more arrive. */
export function createSpeaker({ api, context, failed, changed }: { api: SpeechApi; context: (sampleRate: number) => AudioContext; failed: (e: unknown) => void; changed: () => void }) {
  let now: Speaking = null, run = "", count = 0;
  let audio: AudioContext | null = null, next = 0, playing = 0, whole = false; // `next`: the frame the next piece begins at
  const say = (to: Speaking) => { now = to; changed(); };
  /** `gently`: the last of it is still on its way to the loudspeaker. */
  function over(gently = false, to: Speaking = null) {
    const was = audio;
    audio = null; run = ""; next = playing = 0; whole = false;
    if (was) setTimeout(() => void was.close().catch(() => {}), gently ? 400 : 0);
    if (was && !gently) void was.suspend().catch(() => {});
    if (now || to) say(to);
  }
  function stop() {
    if (!run) return;
    void api.stop(run).catch(() => {});
    over();
  }
  function play(sampleRate: number, pcm: Float32Array<ArrayBuffer>) {
    if (!audio) { audio = context(sampleRate); void audio.resume().catch(() => {}); }
    const at = audio, rate = at.sampleRate, from = at.createBufferSource(), buffer = at.createBuffer(1, pcm.length, sampleRate);
    buffer.copyToChannel(pcm, 0);
    from.buffer = buffer;
    from.connect(at.destination);
    // In whole frames, so that no rounding leaves a gap.
    if (next <= at.currentTime * rate) next = Math.ceil((at.currentTime + LEAD) * rate);
    from.start(next / rate);
    next += Math.round((pcm.length * rate) / sampleRate);
    playing++;
    from.onended = () => { if (at === audio && !--playing && whole) over(true); };
    if (now && now.phase !== "playing") say({ item: now.item, phase: "playing" });
  }
  const broke = (e: unknown) => { over(false, now && { item: now.item, phase: "failed" }); failed(e); };
  api.onSpeech((news: Spoken) => {
    if (news.id !== run) return; // of one that was stopped
    if ("pcm" in news) {
      try { play(news.sampleRate, news.pcm); } catch (e) { console.error(e); void api.stop(run).catch(() => {}); broke(new Error("This message could not be read out loud.")); }
    } else if ("progress" in news) {
      if (now && now.phase !== "playing") say(news.progress < 1 ? { item: now.item, phase: "fetching", part: news.progress } : { item: now.item, phase: "loading" });
    } else if ("error" in news) broke(new Error(news.error));
    else { whole = true; if (!playing) over(true); }
  });
  return {
    get: () => now,
    stop,
    /** Reads it, or stops when it is the one being read. */
    toggle(item: string, text: string, voice?: string) {
      const same = !!run && now?.item === item;
      stop();
      if (same) return;
      const mine = (run = `${item}#${++count}`);
      say({ item, phase: "loading" });
      api.start({ id: mine, text, voice }).catch((e) => { if (run === mine) { over(); failed(e); } });
    },
  };
}
