import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { applyEdits, editTurn } from "../apps/web/src/lib/mate-chat/transcript.ts";
import { spokenTurn, spokenTurns, typedTurn, voiceCall } from "../apps/web/src/lib/mate-chat/voice-call.ts";

// What a voice call does (apps/web/src/lib/mate-chat/voice-call.ts). The microphone,
// the speaker and the connection are a stub, as each app that calls brings its own.

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** Lets promises settle and the clock run, a step at a time. */
async function pass(ms) {
  for (let t = 0; t < ms; t += 50) { jest.advanceTimersByTime(50); await Promise.resolve(); await Promise.resolve(); }
}

async function start(over = {}) {
  const agent = { instructions: "Be brief.", before: "", busy: false, step: "", reply: "", failure: "", sent: [], stops: 0,
    open: async (offer) => { agent.offer = offer; return { sdp: "answer" }; },
    send: async (words) => void agent.sent.push(words), stop: async () => void agent.stops++, ...over };
  const seen = { started: 0, ended: [], lines: [], closed: 0, silent: 0, out: [] };
  let on;
  const wire = {
    connect: async (handlers, answer) => { on = handlers; seen.answer = await answer("offer"); },
    send: (data) => void seen.out.push(JSON.parse(data)), silence: () => void seen.silent++, close: () => void seen.closed++,
    mute: () => {}, levels: () => [0, 0, 0], reason: (e) => `No: ${e.message}`,
  };
  const call = voiceCall(wire, { agent: () => agent, started: () => void seen.started++, lines: (l) => { seen.lines = l; }, ended: (why) => void seen.ended.push(why), room: over.room });
  await call.connect();
  const fire = (event) => on.message(JSON.stringify(event));
  const say = (text, at = 0, who = "input") => fire({ type: `session.${who}_transcript.delta`, delta: text, start_ms: at, end_ms: at + 100 });
  const handOver = async (id) => { fire({ type: "session.delegation.created", delegation: { id } }); await pass(600); };
  const said = () => seen.out.filter((e) => e.type === "session.commentary.append").map((e) => e.content);
  return { agent, seen, call, on, fire, say, handOver, said, live: () => fire({ type: "session.started" }) };
}

test("a request goes to the agent in the person's own words, and its reply is said once it has finished", async () => {
  const c = await start({ before: "The person: hi" });
  expect(c.agent.offer).toMatchObject({ sdp: "offer", voice: "marin", instructions: "Be brief.", opening: expect.stringContaining("The person: hi") });
  expect(c.seen.answer).toBe("answer");
  c.live();
  expect(c.seen.started).toBe(1);
  c.say("Book a table "); c.say("for two", 100);
  await c.handOver("d1");
  expect(c.agent.sent).toEqual(["Book a table for two"]);
  Object.assign(c.agent, { busy: true, step: "Looking" });
  await pass(1000);
  expect(c.said()).toEqual([]);
  Object.assign(c.agent, { busy: false, reply: "**Booked** for 7. See you. Bye now. More detail here." });
  await pass(3000);
  expect(c.said()).toEqual(["Booked for 7. See you. Bye now."]);
  expect(c.seen.out.at(-1).delegation_id).toBe("d1");
  c.call.drop();
});

test("the same words are never sent twice", async () => {
  const c = await start();
  c.live(); c.say("Check my email");
  await c.handOver("d1");
  c.fire({ type: "session.delegation.created", delegation: { id: "d2" } });
  await pass(2500);
  expect(c.agent.sent).toEqual(["Check my email"]);
  expect(c.seen.out.at(-1).content).toContain("No new words were heard");
  c.call.drop();
});

test("asked to stop the work, the call stops it and sends nothing", async () => {
  const c = await start({ busy: true });
  c.live(); c.say("Stop that task");
  await c.handOver("d1");
  expect(c.agent.stops).toBe(1);
  expect(c.agent.sent).toEqual([]);
  c.agent.busy = false;
  await pass(3000);
  expect(c.said()).toEqual(["The work has stopped."]);
  c.call.drop();
});

test("ending a call silences it at once, closes the session and tells the page once", async () => {
  const c = await start();
  c.live(); c.call.end("You left");
  expect(c.seen).toMatchObject({ silent: 1, closed: 0, ended: ["You left"] });
  expect(c.seen.out.at(-1)).toEqual({ type: "session.close" });
  c.fire({ type: "session.closed" });
  expect(c.seen).toMatchObject({ closed: 1, ended: ["You left"] });
});

test("a call whose goodbye is never answered is closed anyway, and one still connecting at once", async () => {
  const c = await start();
  c.live(); c.call.end();
  await pass(4100);
  expect(c.seen.closed).toBe(1);
  const early = await start();
  early.call.end();
  expect(early.seen).toMatchObject({ closed: 1, ended: [""] });
});

test("a call that cannot start, or loses its connection, says why", async () => {
  const refused = await start({ open: async () => { throw new Error("Out of credits"); } });
  expect(refused.seen).toMatchObject({ closed: 1, ended: ["No: Out of credits"] });
  const lost = await start();
  lost.live(); lost.on.lost();
  expect(lost.seen.ended).toEqual(["The connection was lost"]);
});

test("a forgotten call ends after three quiet minutes, but not while the agent works", async () => {
  const c = await start();
  c.live(); await pass(181_000);
  expect(c.seen.ended).toEqual(["The call ended after 3 quiet minutes"]);
  const busy = await start({ busy: true });
  busy.live(); await pass(181_000);
  expect(busy.seen.ended).toEqual([]);
  busy.call.drop();
});

test("a page is given the last three lines, or as many as it has room for", async () => {
  const all = ["one", "two", "three", "four"];
  for (const [room, shown] of [[undefined, 3], [10, 4]]) {
    const c = await start({ room });
    c.live();
    all.forEach((text, i) => c.say(text, i * 5000, i % 2 ? "output" : "input"));
    expect(c.seen.lines.map((l) => l.text)).toEqual(all.slice(-shown));
    c.call.drop();
  }
});

// What a thread that shows only typed words leaves out.
const message = (id, text, role = "user") => ({ id, role, parts: [{ type: "text", text }] });

test("only what a call handed over is left out, never what was typed", () => {
  const spoken = spokenTurn("Yes");
  const thread = [message("a", "Yes"), message("b", spoken), message("c", spoken, "assistant"), message("d", typedTurn(spoken)), { id: "e", role: "user", parts: [{ type: "file" }] }];
  expect([...spokenTurns(thread)]).toEqual(["b"]);
  expect(typedTurn(spoken)).toBe("Yes");
  expect(spoken.trim()).toBe(spoken);
});

test("words that could not be sent are shown", () => {
  expect(spokenTurns([message("local:1", spokenTurn("Book it"))], [{ id: "local:1" }]).size).toBe(0);
});

test("a spoken message edited in the web chat is typed from then on", () => {
  const thread = [message("a", spokenTurn("Book two")), message("b", editTurn("a", spokenTurn("Book three")))];
  const hidden = spokenTurns(thread);
  expect(applyEdits(thread).filter((m) => !hidden.has(m.id)).map((m) => m.id)).toEqual(["b"]);
});
