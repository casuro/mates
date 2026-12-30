import { expect, mock, test } from "bun:test";

mock.module("../apps/agents/phone/src/convex.ts", () => ({ mateSeed: async () => ({ mate: "test" }) }));

const { MateLine, toolActivity } = await import("../apps/agents/phone/src/mate-link.ts");

test("a tool the mate calls becomes what the voice says it is doing, or nothing", () => {
  expect(toolActivity("web_search")).toBe("searching the web");
  expect(toolActivity("browser_click")).toBe("checking a website");
  expect(toolActivity("look")).toBe("working on my computer");
  expect(toolActivity("grep")).toBe("checking the files");
  expect(toolActivity("edit")).toBe("making the requested changes");
  expect(toolActivity("slack_read_messages")).toBe("checking Slack");
  expect(toolActivity("mcp__gmail__search_threads")).toBe("checking your email");
  expect(toolActivity("mcp__google-calendar__list_events")).toBe("checking your calendar");
  expect(toolActivity("mcp__notion__notion-search")).toBe("checking Notion");
  expect(toolActivity("mcp__hub_spot__contacts")).toBe("checking hub spot");
  expect(toolActivity("clock")).toBeNull();
  expect(toolActivity("schedule_routine")).toBeNull();
});


/** A mate whose replies the test writes: each read waits for `settle`, hearing the events sent meanwhile. */
function fakeMate(history = { messages: [], settlements: [] }) {
  const sends = [];
  const readers = [];
  let index = 0;
  return {
    sends,
    client: {
      send: async (options) => {
        sends.push(options);
        return { submissionId: `s${sends.length}` };
      },
      read: (admission, { onEvent, signal }) =>
        new Promise((resolve, reject) => {
          readers.push({ id: admission.submissionId, onEvent, resolve });
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
      history: async () => history,
    },
    /** Every open reader hears every event, as they share one stream. */
    emit(event) {
      const placed = { ...event, position: { batch: 0, index: index++ } };
      for (const reader of readers) reader.onEvent(placed);
    },
    settle(id, answeredBySubmissionId, text = "") {
      this.emit({ type: "submission-settled", submissionId: id, outcome: "completed", answeredBySubmissionId });
      readers.find((reader) => reader.id === id).resolve({ text });
    },
  };
}
const says = (text) => ({ type: "message-delta", messageId: "m", kind: "text", delta: text });
const uses = (toolName) => ({ type: "tool-input", messageId: "m", toolName });
const owner = (text, pin = "none") => ({ caller: "owner", pin, text });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a request is one keyed owner turn, and its answer is what the mate wrote last", async () => {
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client);
  const asked = line.ask(owner("Find the receipt", "checked"), "k1");
  await tick();
  expect(mate.sends).toEqual([{ message: { kind: "user", body: "[Phone, PIN checked] Find the receipt" }, initialData: { mate: "test" }, idempotencyKey: "k1" }]);
  mate.emit(uses("web_search"));
  mate.emit(says("Found "));
  mate.emit(says("it."));
  mate.settle("s1");
  expect(await asked).toEqual({ kind: "answered", text: "Found it." });
});

test("quick work is silent; long work gets the mate's words, then what it is doing, then a waiting line", async () => {
  let now = 0;
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client, () => now);
  const asked = line.ask(owner("Look at my Gmail"), "k1");
  await tick();
  mate.emit(says("I'll look at your inbox."));
  mate.emit(uses("mcp__gmail__search_threads"));
  now = 19_000;
  expect(line.progress("k1")).toBeNull();
  now = 21_000;
  expect(line.progress("k1")).toBe("I'll look at your inbox.");
  mate.emit(uses("web_search"));
  now = 50_000;
  expect(line.progress("k1")).toBeNull();
  now = 52_000;
  expect(line.progress("k1")).toBe("I'm still searching the web.");
  now = 83_000;
  expect(line.progress("k1")).toBe("I'm still on it.");
  expect(line.progress("k1")).toBeNull();
  mate.emit(says("Two need a reply."));
  mate.settle("s1");
  expect(await asked).toEqual({ kind: "answered", text: "Two need a reply." });
});

test("adding to the work, or asking how it goes, starts the quiet again", async () => {
  let now = 0;
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client, () => now);
  const first = line.ask(owner("Book a table"), "k1");
  now = 19_000;
  const second = line.ask(owner("For four"), "k2");
  await tick();
  now = 30_000;
  expect(line.progress("k1")).toBeNull();
  now = 38_000;
  line.status();
  now = 60_000;
  expect(line.progress("k1")).toBeNull();
  now = 69_000;
  expect(line.progress("k1")).toBe("I'm still on it.");
  mate.settle("s1", "s1");
  mate.settle("s2", "s1");
  await Promise.all([first, second]);
});

test("how it is going is answered from what the mate has said and is doing", async () => {
  let now = 1_000;
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client, () => now);
  expect(line.status()).toBe("Nothing is in hand right now.");
  const asked = line.ask(owner("Plan the trip"), "k1");
  await tick();
  now = 21_000;
  expect(line.status()).toBe("In hand for 20 seconds, no answer yet. Nothing to report yet.");
  mate.emit(says("Two flights fit."));
  mate.emit(uses("web_search"));
  // Saying it aloud does not take it from the answer to the question.
  now = 60_000;
  expect(line.progress("k1")).toBe("Two flights fit.");
  now = 21_000;
  expect(line.status()).toBe("In hand for 20 seconds, no answer yet. Right now: searching the web. So far, in your own words: Two flights fit.");
  mate.settle("s1");
  await asked;
});

test("words the line never got to say come with the answer", async () => {
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client);
  const asked = line.ask(owner("Check both"), "k1");
  await tick();
  mate.emit(says("The first is free."));
  mate.emit(uses("web_search"));
  mate.emit(says("The second is not."));
  mate.settle("s1");
  expect(await asked).toEqual({ kind: "answered", text: "The first is free.\n\nThe second is not." });
});

test("a request made while the mate works joins its reply, which is brought back once", async () => {
  let now = 0;
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client, () => now);
  const first = line.ask(owner("Book a table"), "k1");
  await tick();
  const second = line.ask(owner("Make it for four"), "k2");
  await tick();
  expect(mate.sends.map((send) => send.message.body)).toEqual(["[Phone] Book a table", "[Phone] Make it for four"]);
  mate.emit(uses("web_search"));
  // One of the two narrates the work.
  now = 25_000;
  expect(line.progress("k2")).toBeNull();
  expect(line.progress("k1")).toBe("I'm still searching the web.");
  mate.emit(says("Booked for four."));
  mate.settle("s1", "s1");
  mate.settle("s2", "s1");
  expect(await first).toEqual({ kind: "answered", text: "Booked for four." });
  expect(await second).toEqual({ kind: "covered" });
});

test("a request that ran as a reply of its own is answered on its own", async () => {
  const mate = fakeMate();
  const line = new MateLine("mates:one", mate.client);
  const first = line.ask(owner("Weather?"), "k1");
  await tick();
  const second = line.ask(owner("And tomorrow?"), "k2");
  await tick();
  mate.emit(says("Sunny."));
  mate.settle("s1", "s1");
  expect(await first).toEqual({ kind: "answered", text: "Sunny." });
  mate.emit(says("Rain."));
  mate.settle("s2", "s2");
  expect(await second).toEqual({ kind: "answered", text: "Rain." });
});

test("the end of the call stops the waiting, not the mate", async () => {
  const mate = fakeMate();
  const call = new AbortController();
  const asked = new MateLine("mates:one", mate.client).ask(owner("Check my calendar"), "k1", call.signal);
  await tick();
  call.abort();
  expect(mate.sends).toHaveLength(1);
  expect(await asked).toEqual({ kind: "working" });
});

test("a call starts from the visible chat, and knows when work is in hand", async () => {
  const message = (role, text, submissionId, display = "visible") => ({ role, display, submissionId, parts: [{ type: "text", text }] });
  const messages = [message("user", "Draft the  letter", "a"), message("assistant", "Here it is.", "a"), message("system", "plumbing", "a", "hidden"), message("user", "Now send it", "b")];
  const busy = fakeMate({ messages, settlements: [{ submissionId: "a", outcome: "completed" }] });
  expect(await new MateLine("mates:one", busy.client).recent()).toBe("Owner: Draft the letter\nYou: Here it is.\nOwner: Now send it\n(You are still working on the last request.)");
  const failing = { ...busy.client, history: async () => { throw new Error("down"); } };
  expect(await new MateLine("mates:one", failing).recent()).toBe("");
});
