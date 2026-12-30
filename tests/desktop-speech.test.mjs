import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createSpeech } from "../apps/desktop/electron/speech.cjs";
import { FIRST, LONGEST, speakable } from "../apps/desktop/electron/speech-text.cjs";
import { createSpeaker } from "../apps/desktop/src/speaker.ts";

const until = async (check) => { for (const end = Date.now() + 5000; Date.now() < end;) { if (check()) return; await new Promise((r) => setTimeout(r, 2)); } throw new Error("waited too long"); };
const tick = () => new Promise((r) => setTimeout(r, 15));

describe("a message as it is said", () => {
  const says = (text, ...said) => expect(speakable(text)).toEqual(said);

  test("marks are dropped and the words stay", () => {
    says("# The *plan* #\n\nTake **pitch 9**, _not_ ~~pitch 14~~ `now`.", "The plan.", "Take pitch 9, not pitch 14 now.");
    says("> Quoted\n> twice\n\n***\n\nSetext\n===\nafter", "Quoted twice.", "Setext.", "after.");
    says("2 * 3 * 4 is snake_case_name and __init__ and `**kept**` and \\*stars\\*", "2 * 3 * 4 is snake_case_name and init and **kept** and *stars*.");
    says("Fish &amp; chips&nbsp;<b>hot</b><br>now <!-- hidden -->", "Fish & chips hot now.");
    says("Mon -> Tue \u2192 Wed", "Mon, Tue, Wed.");
  });

  test("a link is its label and a bare address its site", () => {
    says("See [the list](https://shop.example/a_(b)?c=1 \"Title\") or https://www.harbour.example/pitches/9?x=1.", "See the list or harbour.example.");
    says("[https://a.example/long/path](https://a.example/long/path), <https://b.example/x> (www.c.example/y) d.example/z!", "a.example, b.example (c.example) d.example!");
    says("[![A loaf](a.png)](https://x.example) and ![](b.png) here, [the page][1] [not one]\n\n[1]: https://x.example/1", "A loaf and here, the page [not one].");
    says("Write to <mailto:lena@bakery.example>.", "Write to lena@bakery.example.");
  });

  test("code is left out, also while it is still being written, and said once for blocks in a row", () => {
    says("Run this:\n```sh\nrm -rf **x**\n```\nThen that.", "Run this.", "Code left out.", "Then that.");
    says("```\na\n```\n\n~~~js\n```\nb\n~~~\nDone", "Code left out.", "Done.");
    says("Here:\n```js\nconst a", "Here.", "Code left out.");
  });

  test("a table is read by row, with what each cell is", () => {
    says("| Customer | Amount | Note |\n|---|--:|:-:|\n| **Riverside** | $420 | |\n| [Willow](https://w.example) | $1.50 | a \\| b |\n\nThat is all", "Customer: Riverside, Amount: $420.", "Customer: Willow, Amount: $1.50, Note: a | b.", "That is all.");
    says("a | b\n--- | ---", "a, b.");
    says("This | is no table\nat all", "This | is no table at all.");
  });

  test("items are said one by one, and a number does not end a sentence", () => {
    says("- [x] Bread\n- Milk;\n  and oats\n\n1. Sat 7 Feb\n2) Sun", "Bread.", "Milk; and oats.", "1: Sat 7 Feb.", "2: Sun.");
  });

  test("emoji are not said, in any of their shapes, and digits and signs are", () => {
    says("Done \u2705! \u{1F469}\u{1F3FD}\u200D\u{1F4BB} \u{1F1EB}\u{1F1F7} 1\uFE0F\u20E3 \u2764\uFE0F Call 555 #9 \u00A9 2026", "Done!", "Call 555 #9 \u00A9 2026.");
    says("\u{1F389}\u{1F389}"); says(""); says(undefined); says("---\n\n***");
  });

  test("sentences are split where they end, and not after a short form", () => {
    says("Dr. Lee paid $4.50, e.g. for tea. Was it good? Yes! See v1.2.3 now.", "Dr. Lee paid $4.50, e.g. for tea.", "Was it good?", "Yes!", "See v1.2.3 now.");
    says("\u4ECA\u5929\u5F88\u597D\u3002\u660E\u5929\u89C1\u3002", "\u4ECA\u5929\u5F88\u597D\u3002", "\u660E\u5929\u89C1\u3002");
  });

  test("long ones are cut after a comma or between words, the first the shortest, and nothing is lost", () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}${i % 9 ? "" : ","}`).join(" "), out = speakable(words);
    expect(out[0].length).toBeLessThanOrEqual(FIRST);
    expect(Math.max(...out.map((s) => s.length))).toBeLessThanOrEqual(LONGEST);
    expect(out.join(" ")).toBe(`${words}.`);
    expect(out[0]).toEndWith(",");
    const run = speakable("\u{20000}".repeat(500));
    expect(run.join("")).toBe(`${"\u{20000}".repeat(500)}.`);
    expect(run.every((s) => s.isWellFormed())).toBe(true);
  });

  test("a long message of unclosed marks takes no time", () => {
    const began = performance.now();
    for (const mark of ["**a ", "[a](", "`a ", "<a ", "_a ", "| a ", "~~a ", "https://a.example/", "((("]) speakable(mark.repeat(15_000));
    expect(performance.now() - began).toBeLessThan(4000);
  });
});

describe("reading in the main process", () => {
  /** A voice whose sentences end when the test says so. */
  function voice() {
    const said = [];
    return { said, start: ({ text, voice: by, signal, onChunk }) => new Promise((end, fail) => { said.push({ text, voice: by, signal, onChunk, end, fail }); }) };
  }
  const VOICES = [{ id: "harper", name: "Harper" }, { id: "miles", name: "Miles" }];
  const reader = ({ engine, ...more }) => { const speech = createSpeech(more); speech.use({ available: () => true, voices: () => VOICES, close() {}, ...engine }); return speech; };
  const pcm = (n = 24) => new Float32Array(n).fill(0.1), chunk = (n) => ({ sampleRate: 24_000, pcm: pcm(n) });

  test("without a voice it is not offered, and says so", () => {
    const speech = createSpeech({ on() {} });
    expect(speech.state()).toBeNull();
    speech.progress(0.5);
    expect(() => speech.start({ id: "a", text: "Hi" })).toThrow("There is no voice to read this out loud.");
    speech.stop("a");
    speech.use({ available: () => false, voices: () => VOICES });
    expect(speech.state()).toBeNull();
    expect(() => speech.start({ id: "a", text: "Hi" })).toThrow("There is no voice");
    speech.use({ available: () => true, voices: () => VOICES, ready: () => true });
    expect(speech.state()).toEqual({ voices: VOICES, kept: true });
  });

  test("the chosen voice reads all of it, and how much of the voices is here is told of what is wanted now", async () => {
    const engine = voice(), news = [], speech = reader({ engine, on: (n) => news.push(n) });
    speech.start({ id: "a", text: "One. Two.", voice: "miles" });
    speech.progress(0.5);
    engine.said[0].onChunk(chunk()); engine.said[0].end();
    await until(() => engine.said.length === 2);
    expect(engine.said.map((s) => s.voice)).toEqual(["miles", "miles"]);
    speech.stop("a");
    speech.progress(0.7);
    expect(news.map((n) => n.progress)).toEqual([0.5, undefined]);
  });

  test("taking the voices off the Mac ends what is read first, without an error", async () => {
    const engine = voice(), news = [], order = [];
    const speech = reader({ engine: { ...engine, remove: async () => { order.push(engine.said[0].signal.aborted); engine.said[0].fail(new Error("aborted")); } }, on: (n) => news.push(n) });
    speech.start({ id: "a", text: "One." });
    await speech.remove();
    await tick();
    expect([order, news]).toEqual([[true], []]);
  });

  test("voices that cannot be fetched are an error that says why, and the next try asks again", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      const engine = voice(), news = [], speech = reader({ engine, on: (n) => news.push(n) });
      for (const [i, code] of ["offline", "download"].entries()) {
        speech.start({ id: String(i), text: "One." });
        engine.said[i].fail(Object.assign(new Error("ENOTFOUND"), { code }));
        await until(() => news.length > i);
      }
      expect(news).toEqual([{ id: "0", error: "The voice could not be downloaded: this Mac is offline." }, { id: "1", error: "The voice could not be downloaded." }]);
    } finally { quiet.mockRestore(); }
  });

  test("sentences go one after the other, and the end comes once all are said", async () => {
    const engine = voice(), news = [], speech = reader({ engine, on: (n) => news.push(n) });
    speech.start({ id: "a", text: "**One.** Two." });
    await until(() => engine.said.length === 1);
    engine.said[0].onChunk({ sampleRate: 24_000, pcm: new Float32Array(100).subarray(10, 20) });
    expect(news[0]).toMatchObject({ id: "a", sampleRate: 24_000 });
    expect(news[0].pcm.buffer.byteLength).toBe(40);
    await tick();
    expect(engine.said.length).toBe(1);
    engine.said[0].end();
    await until(() => engine.said.length === 2);
    expect(engine.said.map((s) => s.text)).toEqual(["One.", "Two."]);
    engine.said[1].onChunk(chunk());
    engine.said[1].end();
    await until(() => news.at(-1).end);
    expect(news.length).toBe(3);
  });

  test("stopped, or replaced by another, nothing more of it is told", async () => {
    const engine = voice(), news = [], speech = reader({ engine, on: (n) => news.push(n) });
    speech.start({ id: "a", text: "One. Two." });
    await until(() => engine.said.length === 1);
    speech.stop("other");
    expect(engine.said[0].signal.aborted).toBe(false);
    speech.start({ id: "b", text: "Three." });
    expect(engine.said[0].signal.aborted).toBe(true);
    engine.said[0].onChunk(chunk()); engine.said[0].end();
    speech.stop("a"); // the one before: `b` goes on
    engine.said[1].onChunk(chunk());
    expect(news.map((n) => n.id)).toEqual(["b"]);
    speech.stop();
    engine.said[1].fail(new Error("aborted"));
    await tick();
    expect(engine.said.length).toBe(2);
    expect(news.length).toBe(1);
  });

  test("a voice that fails, or says nothing, is an error in plain words; with nothing to say it is not asked", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const start of [async () => { throw new Error("model 0x1F"); }, async () => {}, () => { throw new Error("at once"); }]) {
        const news = [], speech = reader({ engine: { start }, on: (n) => news.push(n) });
        speech.start({ id: "a", text: "One. Two." });
        await until(() => news.length);
        expect(news).toEqual([{ id: "a", error: "This message could not be read out loud." }]);
        expect(() => speech.start({ id: "b", text: "\u{1F389}" })).toThrow("There is nothing in this message to read out loud.");
      }
    } finally { quiet.mockRestore(); }
  });

  test("the voice waits while the window has enough in hand, and a stop ends the wait", async () => {
    const engine = voice(), speech = reader({ engine, on() {}, ahead: 100, now: () => 1 });
    speech.start({ id: "a", text: "One. Two." });
    await until(() => engine.said.length === 1);
    engine.said[0].onChunk(chunk(24_000 * 60)); engine.said[0].end();
    await tick();
    expect(engine.said.length).toBe(1);
    speech.stop("a");
    speech.start({ id: "b", text: "Three." });
    await until(() => engine.said.length === 2);
    expect(engine.said[1].text).toBe("Three.");
  });
});

describe("playing in the window", () => {
  let speakers = [];
  function setUp({ rate, start } = {}) {
    const calls = [], errors = [], made = [], phases = [];
    let tell;
    const api = { start: async (m) => { calls.push(["start", m.id, m.text, m.voice]); await start?.(); }, stop: async (id) => { calls.push(["stop", id]); }, onSpeech: (cb) => { tell = cb; return () => {}; } };
    const context = (asked) => {
      const c = { sampleRate: rate ?? asked, currentTime: 0, destination: {}, sources: [], closed: 0, resume: async () => {}, suspend: async () => {}, close: async () => { c.closed++; },
        createBuffer: (_n, length, sampleRate) => ({ length, sampleRate, copyToChannel() {} }),
        createBufferSource: () => { const s = { connect() {}, start(at) { s.at = at; c.sources.push(s); } }; return s; } };
      made.push(c);
      return c;
    };
    const speaker = createSpeaker({ api, context, failed: (e) => errors.push(e.message), changed: () => phases.push(speaker.get()?.phase ?? null) });
    speakers.push(speaker);
    return { speaker, calls, errors, made, phases, tell: (n) => tell(n), id: () => calls.findLast((c) => c[0] === "start")[1] };
  }
  afterEach(() => { speakers.forEach((s) => s.stop()); speakers = []; });
  const pcm = (n) => new Float32Array(n);

  test("pieces follow each other to the frame, and it is over when the last was heard", () => {
    const w = setUp();
    w.speaker.toggle("m1", "Hi");
    expect(w.speaker.get()).toEqual({ item: "m1", phase: "loading" });
    for (const n of [1001, 997, 2400]) w.tell({ id: w.id(), sampleRate: 24_000, pcm: pcm(n) });
    const [a, b, c] = w.made[0].sources.map((s) => Math.round(s.at * 24_000));
    expect([b - a, c - b]).toEqual([1001, 997]);
    w.tell({ id: w.id(), end: true });
    const [x, y, z] = w.made[0].sources;
    x.onended(); y.onended();
    expect(w.speaker.get().phase).toBe("playing");
    z.onended();
    expect(w.speaker.get()).toBeNull();
    expect(w.phases).toEqual(["loading", "playing", null]);
    expect(w.calls.filter((k) => k[0] === "stop")).toEqual([]);
  });

  test("after it ran dry it goes on from now, and does not end before the end is told", () => {
    const w = setUp({ rate: 48_000 });
    w.speaker.toggle("m1", "Hi");
    w.tell({ id: w.id(), sampleRate: 24_000, pcm: pcm(2400) });
    const ctx = w.made[0];
    ctx.sources[0].onended();
    expect(w.speaker.get().phase).toBe("playing");
    ctx.currentTime = 5;
    for (let i = 0; i < 2; i++) w.tell({ id: w.id(), sampleRate: 24_000, pcm: pcm(2400) });
    expect(ctx.sources[1].at).toBeGreaterThan(5);
    expect(ctx.sources[2].at - ctx.sources[1].at).toBeCloseTo(0.1, 6);
  });

  test("pressed again it stops; another takes its place; what still comes of the first is dropped", async () => {
    const w = setUp();
    w.speaker.toggle("m1", "Hi");
    const first = w.id();
    w.speaker.toggle("m1", "Hi");
    expect(w.speaker.get()).toBeNull();
    w.speaker.toggle("m1", "Hi");
    const second = w.id();
    expect(second).not.toBe(first);
    w.tell({ id: first, sampleRate: 24_000, pcm: pcm(10) }); w.tell({ id: first, error: "late" });
    expect(w.speaker.get().phase).toBe("loading");
    w.tell({ id: second, sampleRate: 24_000, pcm: pcm(10) });
    w.speaker.toggle("m2", "Ho");
    expect(w.speaker.get()).toEqual({ item: "m2", phase: "loading" });
    expect(w.calls.map((c) => c[0])).toEqual(["start", "stop", "start", "stop", "start"]);
    await until(() => w.made[0].closed === 1);
    expect(w.errors).toEqual([]);
  });

  test("what goes wrong is said once, and the button is as before", async () => {
    const w = setUp({ start: async () => { throw new Error("There is no voice."); } });
    w.speaker.toggle("m1", "Hi");
    await until(() => w.errors.length);
    expect(w.speaker.get()).toBeNull();
    const x = setUp();
    x.speaker.toggle("m1", "Hi");
    x.tell({ id: x.id(), error: "This message could not be read out loud." });
    expect([w.errors, x.errors, x.speaker.get()]).toEqual([["There is no voice."], ["This message could not be read out loud."], { item: "m1", phase: "failed" }]);
    x.speaker.toggle("m1", "Hi");
    expect(x.speaker.get().phase).toBe("loading");
  });

  test("while the voices are fetched it says how far that is, and then goes on by itself", () => {
    const w = setUp();
    w.speaker.toggle("m1", "Hi", "miles");
    expect(w.calls[0].slice(2)).toEqual(["Hi", "miles"]);
    w.tell({ id: w.id(), progress: 0.25 });
    expect(w.speaker.get()).toEqual({ item: "m1", phase: "fetching", part: 0.25 });
    w.tell({ id: w.id(), progress: 1 });
    expect(w.speaker.get()).toEqual({ item: "m1", phase: "loading" });
    w.tell({ id: w.id(), sampleRate: 24_000, pcm: pcm(10) });
    expect(w.speaker.get()).toEqual({ item: "m1", phase: "playing" });
  });
});
